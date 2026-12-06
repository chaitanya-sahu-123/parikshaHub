import crypto from 'node:crypto'
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { sql } from 'drizzle-orm'
import { consumeWithRetry, createBroker, createDatabase, createObjectStore, ensureBucket, event, parseMessage } from '../shared.js'
import type { EventEnvelope } from '../shared.js'

const bucket = process.env.S3_BUCKET || 'parikshahub'

type SheetInput = {
  candidateId: string
  shiftId: string
  answers: Record<string, string | null>
  imageBase64: string
  attendanceStatus?: 'present' | 'absent' | 'unknown'
}

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('exams.sql')
  const { connection, channel } = await createBroker()
  const store = createObjectStore()
  await ensureBucket(store, bucket)
  await consumeWithRetry(channel, 'exam.scan-processing', ['scan.batch.complete'], async (message) => {
    const envelope = parseMessage<{ batchId: string }>(message)
      await processBatch(envelope)
    })
  console.log('Scan worker ready.')
  process.on('SIGTERM', () => {
    void connection.close()
    void pool.end()
    void store.destroy()
  })

  async function processBatch(envelope: EventEnvelope<{ batchId: string }>): Promise<void> {
    const batchId = envelope.data.batchId
    const batchResult = await db.execute(sql`
      SELECT status, expected_chunks FROM scan_batches WHERE batch_id = ${batchId}
    `)
    const batch = batchResult.rows[0] as { status: string; expected_chunks: number } | undefined
    if (!batch) throw new Error('Batch does not exist.')
    if (batch.status === 'completed') return
    await db.execute(sql`UPDATE scan_batches SET status = 'processing', error = NULL WHERE batch_id = ${batchId}`)

    const chunks = await db.execute(sql`
      SELECT chunk_number, object_key FROM scan_chunks WHERE batch_id = ${batchId} ORDER BY chunk_number
    `)
    if (chunks.rows.length !== Number(batch.expected_chunks)) throw new Error('Batch is missing one or more uploaded chunks.')
    const buffers: Buffer[] = []
    for (const row of chunks.rows as Array<{ object_key: string }>) {
      const object = await store.send(new GetObjectCommand({ Bucket: bucket, Key: row.object_key }))
      if (!object.Body) throw new Error('Chunk object has no body.')
      buffers.push(Buffer.from(await object.Body.transformToByteArray()))
    }
    const sheets = JSON.parse(Buffer.concat(buffers).toString('utf8')) as SheetInput[]
    if (!Array.isArray(sheets)) throw new Error('The uploaded scan batch must contain a sheet array.')

    for (const sheet of sheets) {
      await processSheet(batchId, sheet)
    }
    await db.execute(sql`UPDATE scan_batches SET status = 'completed', error = NULL WHERE batch_id = ${batchId}`)
  }

  async function processSheet(batchId: string, sheet: SheetInput): Promise<void> {
    if (!sheet || typeof sheet.candidateId !== 'string' || typeof sheet.shiftId !== 'string'
      || !sheet.answers || typeof sheet.answers !== 'object' || typeof sheet.imageBase64 !== 'string') {
      await queueReview(batchId, null, 'Malformed answer-sheet record.', sheet)
      return
    }
    const image = Buffer.from(sheet.imageBase64, 'base64')
    const validImage = isImage(image)
    const imageChecksum = crypto.createHash('sha256').update(image).digest('hex')
    const allocation = await db.execute(sql`
      SELECT shift_id FROM allocations WHERE candidate_id = ${sheet.candidateId}
    `)
    const attendanceStatus = sheet.attendanceStatus || 'present'
    const mismatch = allocation.rows[0]?.shift_id !== sheet.shiftId
    const reviewRequired = !validImage || mismatch || attendanceStatus !== 'present'
    if (reviewRequired) {
      const reason = !validImage ? 'Corrupt or unreadable scan image.'
        : mismatch ? 'Candidate has no matching allocation for this shift.'
          : 'Attendance is absent or not confirmed.'
      await queueReview(batchId, sheet.candidateId, reason, sheet)
    }
    const objectKey = `answer-sheets/${imageChecksum}`
    await store.send(new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Body: image,
      ContentType: validImage ? (image[0] === 0xff ? 'image/jpeg' : 'image/png') : 'application/octet-stream',
    }))
    const inserted = await db.execute(sql`
      INSERT INTO answer_sheets (
        id, batch_id, candidate_id, shift_id, checksum, object_key, answers, attendance_status, review_required
      ) VALUES (
        ${crypto.randomUUID()}, ${batchId}, ${sheet.candidateId}, ${sheet.shiftId}, ${imageChecksum}, ${objectKey},
        ${JSON.stringify(sheet.answers)}::jsonb, ${attendanceStatus}, ${reviewRequired}
      )
      ON CONFLICT (checksum) DO NOTHING
      RETURNING id
    `)
    if (inserted.rows.length && !reviewRequired) {
      const uploaded = event('answer-sheet.uploaded', {
        sheetId: inserted.rows[0].id,
        candidateId: sheet.candidateId,
        shiftId: sheet.shiftId,
      }, sheet.candidateId)
      await db.execute(sql`
        INSERT INTO outbox (id, event_type, payload) VALUES
        (${uploaded.id}, ${uploaded.type}, ${JSON.stringify(uploaded)}::jsonb)
      `)
    }
  }

  async function queueReview(batchId: string, candidateId: string | null, reason: string, payload: unknown): Promise<void> {
    await db.execute(sql`
      INSERT INTO sheet_review_queue (id, batch_id, candidate_id, reason, payload)
      VALUES (${crypto.randomUUID()}, ${batchId}, ${candidateId}, ${reason}, ${JSON.stringify(payload)}::jsonb)
    `)
  }
}

function isImage(data: Buffer): boolean {
  return (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    || (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
}

void main().catch((error: unknown) => {
  console.error('Scan worker failed to start:', error)
  process.exitCode = 1
})
