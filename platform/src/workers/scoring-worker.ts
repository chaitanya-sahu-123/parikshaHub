import { sql } from 'drizzle-orm'
import { consumeWithRetry, createBroker, createDatabase, event, parseMessage } from '../shared.js'
import type { EventEnvelope } from '../shared.js'

type ScoringJob = { runId?: string; shiftId: string; keyVersion?: number }
type SheetScore = {
  id: string
  shift_id: string
  answers: Record<string, string | null>
  key_version: number
  key_answers: Record<string, string | string[] | null>
  dropped_questions: number[]
  raw: number
  wrong: number
}

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('exams.sql')
  const { connection, channel } = await createBroker()
  await consumeWithRetry(channel, 'exam.scoring', ['scoring.recompute', 'answer-sheet.uploaded'], async (message) => {
      const envelope = parseMessage<Record<string, unknown>>(message)
      if (envelope.type === 'scoring.recompute') {
        const job = envelope.data as ScoringJob
        await recompute(job, envelope.id)
      } else {
        const job = envelope.data as { shiftId: string }
        const latestKey = await db.execute(sql`
          SELECT version FROM answer_keys WHERE shift_id = ${job.shiftId}
          ORDER BY version DESC LIMIT 1
        `)
        if (latestKey.rows[0]) await recompute({ shiftId: job.shiftId }, envelope.id)
        else await markEventProcessed(envelope.id)
      }
    })
  console.log('Scoring worker ready.')
  process.on('SIGTERM', () => { void connection.close(); void pool.end() })

  async function recompute(job: ScoringJob, eventId: string): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(481902002)`)
      const seen = await tx.execute(sql`
        INSERT INTO processed_events (event_id) VALUES (${eventId})
        ON CONFLICT DO NOTHING RETURNING event_id
      `)
      if (!seen.rows.length) return
      if (job.runId) {
        await tx.execute(sql`
          UPDATE scoring_runs SET status = 'running', error = NULL
          WHERE id = ${job.runId} AND status != 'completed'
        `)
      }

      const sheetRows = await tx.execute(sql`
        SELECT sh.id, sh.shift_id, sh.answers, k.version AS key_version,
          k.answers AS key_answers, k.dropped_questions
        FROM answer_sheets sh
        JOIN LATERAL (
          SELECT version, answers, dropped_questions FROM answer_keys
          WHERE shift_id = sh.shift_id ORDER BY version DESC LIMIT 1
        ) k ON true
        WHERE sh.attendance_status = 'present' AND sh.review_required = false
        ORDER BY sh.shift_id, sh.id
      `)
      const scores = (sheetRows.rows as Omit<SheetScore, 'raw' | 'wrong'>[]).map((sheet) => ({
        ...sheet,
        ...calculateRaw(sheet.answers, sheet.key_answers, sheet.dropped_questions),
      }))
      const byShift = new Map<string, number[]>()
      for (const score of scores) {
        const values = byShift.get(score.shift_id) || []
        values.push(score.raw)
        byShift.set(score.shift_id, values)
      }
      const shiftStatistics: Record<string, { mean: number; standardDeviation: number }> = {}
      for (const [shiftId, values] of byShift) shiftStatistics[shiftId] = stats(values)
      const overall = stats(scores.map((score) => score.raw))
      const normalization = await tx.execute(sql`
        INSERT INTO normalization_versions (shift_statistics, overall_mean, overall_standard_deviation)
        VALUES (
          ${JSON.stringify(shiftStatistics)}::jsonb,
          ${overall.mean},
          ${overall.standardDeviation || 1}
        )
        RETURNING id
      `)
      const normalizationVersion = Number(normalization.rows[0].id)
      for (let offset = 0; offset < scores.length; offset += 500) {
        const batch = scores.slice(offset, offset + 500)
        const values = batch.map((score) => {
          const shift = shiftStatistics[score.shift_id]
          const normalized = shift && shift.standardDeviation > 0
            ? ((score.raw - shift.mean) / shift.standardDeviation) * (overall.standardDeviation || 1) + overall.mean
            : overall.mean
          return sql`(
            ${score.id}, ${score.key_version}, ${normalizationVersion}, ${score.raw},
            ${Math.round(normalized * 100) / 100}, ${score.wrong}
          )`
        })
        await tx.execute(sql`
          INSERT INTO scores (sheet_id, key_version, normalization_version, raw_score, normalized_score, wrong_answers)
          VALUES ${sql.join(values, sql`, `)}
          ON CONFLICT (sheet_id, key_version, normalization_version) DO NOTHING
        `)
      }
      if (job.runId) {
        await tx.execute(sql`
          UPDATE scoring_runs SET status = 'completed', completed_at = now(), error = NULL
          WHERE id = ${job.runId}
        `)
      }
      const done = event('scoring.completed', {
        shiftId: job.shiftId,
        keyVersion: job.keyVersion || null,
        normalizationVersion,
        sheetsScored: scores.length,
      }, job.runId || job.shiftId)
      await tx.execute(sql`
        INSERT INTO outbox (id, event_type, payload) VALUES
        (${done.id}, ${done.type}, ${JSON.stringify(done)}::jsonb)
      `)
    })
  }

  async function markEventProcessed(eventId: string): Promise<void> {
    await db.execute(sql`
      INSERT INTO processed_events (event_id) VALUES (${eventId}) ON CONFLICT DO NOTHING
    `)
  }
}

function calculateRaw(
  candidateAnswers: Record<string, string | null>,
  answerKey: Record<string, string | string[] | null>,
  droppedQuestions: number[],
): { raw: number; wrong: number } {
  const dropped = new Set(droppedQuestions)
  let raw = 0
  let wrong = 0
  for (let question = 1; question <= 150; question += 1) {
    if (dropped.has(question)) {
      raw += 1
      continue
    }
    const response = candidateAnswers[String(question)]
    if (!response) continue
    const correct = answerKey[String(question)]
    const accepted = Array.isArray(correct) ? correct : correct === null ? [] : [correct]
    if (accepted.includes(response)) raw += 1
    else {
      raw -= 0.25
      wrong += 1
    }
  }
  return { raw, wrong }
}

function stats(values: number[]): { mean: number; standardDeviation: number } {
  if (!values.length) return { mean: 0, standardDeviation: 0 }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return { mean, standardDeviation: Math.sqrt(variance) }
}

void main().catch((error: unknown) => {
  console.error('Scoring worker failed to start:', error)
  process.exitCode = 1
})
