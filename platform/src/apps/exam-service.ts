import crypto from 'node:crypto'
import express from 'express'
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { sql } from 'drizzle-orm'
import { consumeWithRetry, createBroker, createDatabase, createObjectStore, createRedis, ensureBucket, event, parseMessage, requiredEnv, startHttp, startOutboxPublisher } from '../shared.js'
import type { EventEnvelope } from '../shared.js'

const districts = Array.from({ length: 30 }, (_, index) => `District ${String(index + 1).padStart(2, '0')}`)
const bucket = requiredEnv('S3_BUCKET')

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('exams.sql')
  const { connection, channel } = await createBroker()
  const redis = createRedis()
  const objectStore = createObjectStore()
  await ensureBucket(objectStore, bucket)
  await redis.ping()
  await seedCentres(db)
  await startOutboxPublisher(db, channel, 'outbox')

  await consumeWithRetry(channel, 'exam.candidate-sync', ['candidate.submitted', 'candidate.paid'], async (message) => {
      const envelope = parseMessage<Record<string, unknown>>(message)
      await syncCandidate(envelope)
    }, { prefetch: 20 })

  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.get('/health', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`)
      await redis.ping()
      res.json({ status: 'ok', service: 'exam-service' })
    } catch {
      res.status(503).json({ status: 'unavailable' })
    }
  })
  app.get('/centres', async (_req, res, next) => {
    try {
      const cached = await redis.get('exam:centres:v1')
      if (cached) return res.json({ centres: JSON.parse(cached) })
      const result = await db.execute(sql`
        SELECT c.id, c.district, c.name, c.accessible, c.capacity,
          COALESCE(json_agg(json_build_object(
            'id', s.id, 'day', s.exam_day, 'shift', s.shift_number, 'capacity', s.capacity
          ) ORDER BY s.exam_day, s.shift_number) FILTER (WHERE s.id IS NOT NULL), '[]') AS shifts
        FROM centres c LEFT JOIN shifts s ON s.centre_id = c.id
        GROUP BY c.id ORDER BY c.district, c.id
      `)
      await redis.set('exam:centres:v1', JSON.stringify(result.rows), 'EX', 15)
      res.json({ centres: result.rows })
    } catch (error) {
      next(error)
    }
  })
  app.get('/candidates/:id', async (req, res, next) => {
    try {
      const result = await db.execute(sql`SELECT id, payment_status, roll_number FROM candidates WHERE id = ${req.params.id}`)
      if (!result.rows[0]) return res.status(404).json({ error: 'Candidate not synchronized yet.' })
      res.json({ candidate: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })
  app.post('/allocations/run', async (_req, res, next) => {
    try {
      const id = crypto.randomUUID()
      const queued = event('allocation.run', { runId: id }, id)
      await db.transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO allocation_runs (id, status) VALUES (${id}, 'queued')`)
        await tx.execute(sql`
          INSERT INTO outbox (id, event_type, payload) VALUES
          (${queued.id}, ${queued.type}, ${JSON.stringify(queued)}::jsonb)
        `)
      })
      res.status(202).json({ runId: id, status: 'queued' })
    } catch (error) {
      next(error)
    }
  })
  app.get('/allocations/runs/:id', async (req, res, next) => {
    try {
      const result = await db.execute(sql`SELECT * FROM allocation_runs WHERE id = ${req.params.id}`)
      if (!result.rows[0]) return res.status(404).json({ error: 'Allocation run not found.' })
      res.json({ run: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })
  app.get('/scan-batches/:batchId', async (req, res, next) => {
    try {
      const result = await db.execute(sql`
        SELECT b.batch_id, b.expected_chunks, b.expected_sheets, b.status, b.error, b.completed_at,
          count(c.chunk_number)::int AS received_chunks
        FROM scan_batches b LEFT JOIN scan_chunks c ON c.batch_id = b.batch_id
        WHERE b.batch_id = ${req.params.batchId}
        GROUP BY b.batch_id
      `)
      if (!result.rows[0]) return res.status(404).json({ error: 'Scan batch not found.' })
      res.json({ batch: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })
  app.post('/admit-cards/generate', async (req, res, next) => {
    try {
      const candidateIds = Array.isArray(req.body?.candidateIds)
        ? req.body.candidateIds.filter((id: unknown): id is string => typeof id === 'string')
        : null
      const priority = Number.isInteger(req.body?.priority) ? Number(req.body.priority) : 0
      const reissue = req.body?.reissue === true
      const queued = await db.transaction(async (tx) => {
        const inserted = await tx.execute(sql`
          WITH eligible AS (
            SELECT c.id FROM candidates c JOIN allocations a ON a.candidate_id = c.id
            WHERE c.payment_status = 'success'
              AND (${candidateIds}::text[] IS NULL OR c.id = ANY(${candidateIds}::text[]))
          ),
          enqueued AS (
            INSERT INTO admit_card_jobs (candidate_id, priority, status, attempts)
            SELECT id, ${priority}, 'queued', 0 FROM eligible
            ON CONFLICT (candidate_id) DO UPDATE SET
              priority = GREATEST(admit_card_jobs.priority, EXCLUDED.priority),
              status = 'queued',
              updated_at = now()
            WHERE admit_card_jobs.status = 'failed'
              OR (${reissue} AND admit_card_jobs.status = 'completed')
            RETURNING candidate_id, priority
          ),
          messages AS (
            SELECT gen_random_uuid() AS id, candidate_id, priority FROM enqueued
          )
          INSERT INTO outbox (id, event_type, payload)
          SELECT id::text, 'admit-card.generate',
            jsonb_build_object(
              'id', id::text,
              'type', 'admit-card.generate',
              'version', 1,
              'occurredAt', now()::text,
              'correlationId', candidate_id,
              'data', jsonb_build_object('candidateId', candidate_id, 'priority', priority)
            )
          FROM messages
          RETURNING id
        `)
        return inserted.rowCount || 0
      })
      res.status(202).json({ queued })
    } catch (error) {
      next(error)
    }
  })
  app.get('/admit-cards/jobs/:candidateId', async (req, res, next) => {
    try {
      const result = await db.execute(sql`
        SELECT j.status AS job_status, c.card_version, c.object_key, c.qr_token, c.valid
        FROM admit_card_jobs j LEFT JOIN admit_cards c
          ON c.candidate_id = j.candidate_id AND c.valid = true
        WHERE j.candidate_id = ${req.params.candidateId}
        ORDER BY c.card_version DESC NULLS LAST LIMIT 1
      `)
      if (!result.rows[0]) return res.status(404).json({ error: 'Admit-card job not found.' })
      res.json({ admitCard: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })
  app.get('/verify/:token', async (req, res, next) => {
    try {
      const result = await db.execute(sql`
        SELECT c.valid, c.card_version, p.candidate_name, p.roll_number,
          p.districts, s.exam_day, s.shift_number, s.starts_at, s.ends_at,
          ce.name AS centre_name, ce.district
        FROM admit_cards c
        JOIN candidates p ON p.id = c.candidate_id
        JOIN allocations a ON a.candidate_id = p.id
        JOIN shifts s ON s.id = a.shift_id
        JOIN centres ce ON ce.id = a.centre_id
        WHERE c.qr_token = ${req.params.token}
      `)
      if (!result.rows[0]) return res.status(404).json({ valid: false, error: 'Unknown admit card.' })
      const card = result.rows[0] as Record<string, unknown>
      res.status(card.valid ? 200 : 410).json({ valid: Boolean(card.valid), card })
    } catch (error) {
      next(error)
    }
  })
  app.post('/scan-batches', async (req, res, next) => {
    try {
      const { batchId, expectedChunks, expectedSheets } = req.body as {
        batchId?: string; expectedChunks?: number; expectedSheets?: number
      }
      if (!batchId || !Number.isInteger(expectedChunks) || Number(expectedChunks) < 1) {
        return res.status(400).json({ error: 'batchId and expectedChunks are required.' })
      }
      await db.execute(sql`
        INSERT INTO scan_batches (batch_id, expected_chunks, expected_sheets)
        VALUES (${batchId}, ${expectedChunks}, ${Number(expectedSheets) || 0})
        ON CONFLICT (batch_id) DO NOTHING
      `)
      res.status(201).json({ batchId })
    } catch (error) {
      next(error)
    }
  })
  app.post('/scan-batches/:batchId/chunks/:chunkNumber', async (req, res, next) => {
    try {
      const batchId = req.params.batchId
      const chunkNumber = Number(req.params.chunkNumber)
      const data = typeof req.body?.dataBase64 === 'string' ? Buffer.from(req.body.dataBase64, 'base64') : Buffer.alloc(0)
      if (!Number.isInteger(chunkNumber) || chunkNumber < 0 || !data.length || data.length > 5 * 1024 * 1024) {
        return res.status(400).json({ error: 'Provide a valid chunk number and chunk of at most 5 MB.' })
      }
      const checksum = crypto.createHash('sha256').update(data).digest('hex')
      const existing = await db.execute(sql`
        SELECT checksum FROM scan_chunks WHERE batch_id = ${batchId} AND chunk_number = ${chunkNumber}
      `)
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) return res.status(409).json({ error: 'Chunk number already has different content.' })
        return res.json({ batchId, chunkNumber, duplicate: true })
      }
      const objectKey = `scan-chunks/${batchId}/${chunkNumber}`
      await objectStore.send(new PutObjectCommand({
        Bucket: bucket, Key: objectKey, Body: data, ContentType: 'application/octet-stream',
      }))
      const batch = await db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO scan_chunks (batch_id, chunk_number, checksum, object_key)
          VALUES (${batchId}, ${chunkNumber}, ${checksum}, ${objectKey})
          ON CONFLICT (batch_id, chunk_number) DO NOTHING
        `)
        const result = await tx.execute(sql`
          SELECT b.expected_chunks, b.completed_at, count(c.chunk_number)::int AS received
          FROM scan_batches b LEFT JOIN scan_chunks c ON c.batch_id = b.batch_id
          WHERE b.batch_id = ${batchId}
          GROUP BY b.expected_chunks, b.completed_at
        `)
        const row = result.rows[0] as { expected_chunks: number; completed_at: string | null; received: number } | undefined
        if (!row) throw new Error('Scan batch not found.')
        if (!row.completed_at && Number(row.received) === Number(row.expected_chunks)) {
          const completed = event('scan.batch.complete', { batchId }, batchId)
          await tx.execute(sql`UPDATE scan_batches SET status = 'queued', completed_at = now() WHERE batch_id = ${batchId}`)
          await tx.execute(sql`
            INSERT INTO outbox (id, event_type, payload) VALUES
            (${completed.id}, ${completed.type}, ${JSON.stringify(completed)}::jsonb)
          `)
        }
        return row
      })
      res.status(201).json({ batchId, chunkNumber, duplicate: false, received: batch.received })
    } catch (error) {
      next(error)
    }
  })
  app.post('/answer-keys/:shiftId', async (req, res, next) => {
    try {
      const answers = req.body?.answers
      const dropped = req.body?.droppedQuestions || []
      if (!answers || typeof answers !== 'object' || Array.isArray(answers) || !Array.isArray(dropped)) {
        return res.status(400).json({ error: 'Provide answers object and droppedQuestions array.' })
      }
      const result = await db.transaction(async (tx) => {
        const inserted = await tx.execute(sql`
          INSERT INTO answer_keys (shift_id, version, answers, dropped_questions)
          SELECT ${req.params.shiftId}, COALESCE(MAX(version), 0) + 1, ${JSON.stringify(answers)}::jsonb,
            ${dropped}
          FROM answer_keys WHERE shift_id = ${req.params.shiftId}
          RETURNING version
        `)
        if (!inserted.rows[0]) {
          const first = await tx.execute(sql`
            INSERT INTO answer_keys (shift_id, version, answers, dropped_questions)
            VALUES (${req.params.shiftId}, 1, ${JSON.stringify(answers)}::jsonb, ${dropped})
            RETURNING version
          `)
          return Number(first.rows[0].version)
        }
        return Number(inserted.rows[0].version)
      })
      const runId = crypto.randomUUID()
      const job = event('scoring.recompute', { runId, shiftId: req.params.shiftId, keyVersion: result }, runId)
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO scoring_runs (id, shift_id, key_version, status)
          VALUES (${runId}, ${req.params.shiftId}, ${result}, 'queued')
        `)
        await tx.execute(sql`
          INSERT INTO outbox (id, event_type, payload) VALUES
          (${job.id}, ${job.type}, ${JSON.stringify(job)}::jsonb)
        `)
      })
      res.status(201).json({ keyVersion: result, scoringRunId: runId })
    } catch (error) {
      next(error)
    }
  })
  app.get('/scoring-runs/:id', async (req, res, next) => {
    try {
      const result = await db.execute(sql`SELECT * FROM scoring_runs WHERE id = ${req.params.id}`)
      if (!result.rows[0]) return res.status(404).json({ error: 'Scoring run not found.' })
      res.json({ run: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })
  app.get('/scores/:candidateId', async (req, res, next) => {
    try {
      const result = await db.execute(sql`
        SELECT sc.*, sh.shift_id, sh.checksum, sh.object_key
        FROM answer_sheets sh JOIN scores sc ON sc.sheet_id = sh.id
        WHERE sh.candidate_id = ${req.params.candidateId}
        ORDER BY sc.key_version DESC, sc.normalization_version DESC
      `)
      res.json({ scores: result.rows })
    } catch (error) {
      next(error)
    }
  })

  if (process.env.SCENARIO_MODE === 'true') {
    app.post('/__scenario/seed-candidates', async (req, res, next) => {
      try {
        const count = Math.max(1, Math.min(900000, Number(req.body?.count) || 10))
        await db.execute(sql`
          INSERT INTO candidates (
            id, candidate_name, email, phone, date_of_birth, districts,
            accessibility_required, submitted_at, payment_status, fee_waived, fee_amount, roll_number
          )
          SELECT
            'load-' || lpad(g::text, 10, '0'),
            'Load Candidate ' || g,
            'load-' || g || '@example.test',
            '+910000000000',
            DATE '1990-01-01' + ((g % 9000)::int),
            ARRAY[
              'District ' || lpad(((g - 1) % 30 + 1)::text, 2, '0'),
              'District ' || lpad(((g + 6) % 30 + 1)::text, 2, '0'),
              'District ' || lpad(((g + 13) % 30 + 1)::text, 2, '0')
            ],
            (g % 10 = 0),
            TIMESTAMPTZ '2026-01-01 00:00:00+00' + (g * interval '1 microsecond'),
            'success',
            false,
            500,
            lpad(g::text, 10, '0')
          FROM generate_series(1, ${count}) AS g
          ON CONFLICT (id) DO NOTHING
        `)
        const total = await db.execute(sql`SELECT count(*)::int AS count FROM candidates WHERE id LIKE 'load-%'`)
        res.status(201).json({ seeded: total.rows[0]?.count })
      } catch (error) {
        next(error)
      }
    })
    app.get('/__scenario/allocation-summary', async (_req, res, next) => {
      try {
        const result = await db.execute(sql`
          SELECT count(*)::int AS allocated,
            count(*) FILTER (WHERE c.accessibility_required AND NOT ce.accessible)::int AS accessibility_violations,
            count(DISTINCT a.candidate_id)::int AS unique_candidates
          FROM allocations a
          JOIN candidates c ON c.id = a.candidate_id
          JOIN centres ce ON ce.id = a.centre_id
          JOIN shifts s ON s.id = a.shift_id
          WHERE c.id LIKE 'load-%'
        `)
        const overfilled = await db.execute(sql`
          SELECT count(*)::int AS count FROM (
            SELECT s.id FROM shifts s LEFT JOIN allocations a ON a.shift_id = s.id
            GROUP BY s.id, s.capacity HAVING count(a.candidate_id) > s.capacity
          ) full_shifts
        `)
        const overfilledCentres = await db.execute(sql`
          SELECT count(*)::int AS count FROM (
            SELECT ce.id, s.id FROM centres ce
            JOIN shifts s ON s.centre_id = ce.id
            LEFT JOIN allocations a ON a.centre_id = ce.id AND a.shift_id = s.id
            GROUP BY ce.id, s.id, ce.capacity HAVING count(a.candidate_id) > ce.capacity
          ) full_centres
        `)
        const digest = await db.execute(sql`
          SELECT md5(string_agg(a.candidate_id || ':' || a.centre_id || ':' || a.shift_id, ',' ORDER BY a.candidate_id)) AS hash
          FROM allocations a WHERE a.candidate_id LIKE 'load-%'
        `)
        res.json({
          ...result.rows[0],
          overfilledShifts: overfilled.rows[0]?.count,
          overfilledCentres: overfilledCentres.rows[0]?.count,
          assignmentHash: digest.rows[0]?.hash,
        })
      } catch (error) {
        next(error)
      }
    })
    app.get('/__scenario/allocated-candidates', async (req, res, next) => {
      try {
        const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 2))
        const result = await db.execute(sql`
          SELECT c.id, a.shift_id FROM candidates c JOIN allocations a ON a.candidate_id = c.id
          WHERE c.id LIKE 'load-%' ORDER BY c.id LIMIT ${limit}
        `)
        res.json({ candidates: result.rows })
      } catch (error) {
        next(error)
      }
    })
    app.get('/__scenario/card-summary', async (_req, res, next) => {
      try {
        const result = await db.execute(sql`
          SELECT count(*)::int AS eligible,
            count(*) FILTER (WHERE j.status = 'completed')::int AS completed_jobs,
            count(*) FILTER (WHERE c.valid)::int AS valid_cards,
            count(*) FILTER (WHERE j.status = 'failed')::int AS failed_jobs
          FROM candidates p
          JOIN allocations a ON a.candidate_id = p.id
          LEFT JOIN admit_card_jobs j ON j.candidate_id = p.id
          LEFT JOIN admit_cards c ON c.candidate_id = p.id AND c.valid = true
          WHERE p.payment_status = 'success'
        `)
        res.json(result.rows[0])
      } catch (error) {
        next(error)
      }
    })
    app.get('/__scenario/scan-summary/:batchId', async (req, res, next) => {
      try {
        const result = await db.execute(sql`
          SELECT count(*)::int AS sheets,
            count(DISTINCT checksum)::int AS unique_sheets,
            count(*) FILTER (WHERE review_required)::int AS review_required
          FROM answer_sheets WHERE batch_id = ${req.params.batchId}
        `)
        const reviews = await db.execute(sql`
          SELECT count(*)::int AS count FROM sheet_review_queue WHERE batch_id = ${req.params.batchId}
        `)
        res.json({ ...result.rows[0], reviewQueue: reviews.rows[0]?.count })
      } catch (error) {
        next(error)
      }
    })
  }

  startHttp(Number(process.env.PORT || 3103), app)
  process.on('SIGTERM', () => {
    void connection.close()
    void pool.end()
    void redis.quit()
    void objectStore.destroy()
  })

  async function syncCandidate(envelope: EventEnvelope<Record<string, unknown>>): Promise<void> {
    const data = envelope.data
    await db.transaction(async (tx) => {
      const seen = await tx.execute(sql`
        INSERT INTO processed_events (event_id) VALUES (${envelope.id})
        ON CONFLICT DO NOTHING RETURNING event_id
      `)
      if (!seen.rows.length) return
      if (envelope.type === 'candidate.submitted') {
        await tx.execute(sql`
          INSERT INTO candidates (
            id, candidate_name, email, phone, date_of_birth, photo_object_key, districts,
            accessibility_required, submitted_at, payment_status, fee_waived, fee_amount, roll_number
          ) VALUES (
            ${String(data.id)}, ${String(data.candidateName)}, ${String(data.email)}, ${String(data.phone)},
            ${String(data.dateOfBirth)}::date, ${data.photoObjectKey || null},
            ${data.districts as string[]}, ${data.accessibilityRequired === true},
            ${String(data.submittedAt)}::timestamptz, ${String(data.paymentStatus)},
            ${data.feeWaived === true}, ${Number(data.feeAmount)}, ${data.rollNumber || null}
          )
          ON CONFLICT (id) DO NOTHING
        `)
      } else {
        await tx.execute(sql`
          INSERT INTO candidates (
            id, candidate_name, email, phone, date_of_birth, photo_object_key, districts,
            accessibility_required, submitted_at, payment_status, fee_waived, fee_amount, roll_number
          ) VALUES (
            ${String(data.id)}, ${String(data.candidateName)}, ${String(data.email)}, ${String(data.phone)},
            ${String(data.dateOfBirth)}::date, ${data.photoObjectKey || null},
            ${data.districts as string[]}, ${data.accessibilityRequired === true},
            ${String(data.submittedAt)}::timestamptz, 'success',
            ${data.feeWaived === true}, ${Number(data.feeAmount)}, ${String(data.rollNumber)}
          )
          ON CONFLICT (id) DO UPDATE SET payment_status = 'success',
            roll_number = EXCLUDED.roll_number, fee_waived = EXCLUDED.fee_waived,
            fee_amount = EXCLUDED.fee_amount
        `)
      }
    })
  }
}

async function seedCentres(db: Awaited<ReturnType<typeof createDatabase>>['db']): Promise<void> {
  const slots = [
    { day: 1, shift: 1, start: '09:00', end: '12:00' },
    { day: 1, shift: 2, start: '13:00', end: '16:00' },
    { day: 1, shift: 3, start: '17:00', end: '20:00' },
    { day: 2, shift: 1, start: '09:00', end: '12:00' },
    { day: 2, shift: 2, start: '13:00', end: '16:00' },
    { day: 2, shift: 3, start: '17:00', end: '20:00' },
  ]
  await db.transaction(async (tx) => {
    for (let districtIndex = 0; districtIndex < districts.length; districtIndex += 1) {
      for (let centreIndex = 1; centreIndex <= 15; centreIndex += 1) {
        const id = `center-${String(districtIndex + 1).padStart(2, '0')}-${String(centreIndex).padStart(2, '0')}`
        const perShiftCapacity = 400 + ((districtIndex * 17 + centreIndex * 13) % 301)
        const accessible = centreIndex % 2 === 0 || centreIndex === 1
        await tx.execute(sql`
          INSERT INTO centres (id, district, name, accessible, capacity)
          VALUES (${id}, ${districts[districtIndex]}, ${`Computer Based Test Centre ${centreIndex}`},
            ${accessible}, ${perShiftCapacity})
          ON CONFLICT (id) DO NOTHING
        `)
        for (const slot of slots) {
          const shiftId = `${id}-d${slot.day}-s${slot.shift}`
          await tx.execute(sql`
            INSERT INTO shifts (id, centre_id, exam_day, shift_number, starts_at, ends_at, capacity)
            VALUES (${shiftId}, ${id}, ${slot.day}, ${slot.shift}, ${slot.start}::time, ${slot.end}::time, ${perShiftCapacity})
            ON CONFLICT (id) DO NOTHING
          `)
        }
      }
    }
  })
}

void main().catch((error: unknown) => {
  console.error('Exam service failed to start:', error)
  process.exitCode = 1
})
