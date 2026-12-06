import crypto from 'node:crypto'
import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { sql } from 'drizzle-orm'
import { consumeWithRetry, createBroker, createDatabase, createObjectStore, createRedis, ensureBucket, event, parseMessage } from '../shared.js'
import type { EventEnvelope } from '../shared.js'

const bucket = process.env.S3_BUCKET || 'parikshahub'

type CardJob = { candidateId: string; priority?: number }
type CandidateDetails = {
  id: string
  candidate_name: string
  email: string
  phone: string
  date_of_birth: string
  photo_object_key: string | null
  districts: string[]
  fee_waived: boolean
  fee_amount: number
  roll_number: string
  centre_name: string
  district: string
  day: number
  shift: number
  starts_at: string
  ends_at: string
}

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('exams.sql')
  const { connection, channel } = await createBroker()
  const objectStore = createObjectStore()
  await ensureBucket(objectStore, bucket)
  const redis = createRedis()
  await consumeWithRetry(channel, 'exam.admit-cards', ['admit-card.generate'], async (message) => {
      const envelope = parseMessage<CardJob>(message)
      await generate(envelope)
      if (await redis.getdel('scenario:crash-admit-once') === '1') {
        console.error('Injected single admit-card worker crash after persisted card.')
        process.exit(1)
      }
    }, { arguments: { 'x-max-priority': 10 } })
  console.log('Admit-card worker ready.')
  process.on('SIGTERM', () => {
    void connection.close()
    void pool.end()
    void objectStore.destroy()
    void redis.quit()
  })

  async function generate(envelope: EventEnvelope<CardJob>): Promise<void> {
    const candidateId = envelope.data.candidateId
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${candidateId}))`)
      const job = await tx.execute(sql`
        SELECT status FROM admit_card_jobs WHERE candidate_id = ${candidateId} FOR UPDATE
      `)
      if (!job.rows.length) throw new Error(`Unknown admit-card job: ${candidateId}`)
      const activeCard = await tx.execute(sql`
        SELECT id FROM admit_cards WHERE candidate_id = ${candidateId} AND valid = true
      `)
      if (job.rows[0].status === 'completed' && activeCard.rows.length) return

      const result = await tx.execute(sql`
        SELECT c.id, c.candidate_name, c.email, c.phone, c.date_of_birth::text,
          c.photo_object_key, c.districts, c.fee_waived, c.fee_amount, c.roll_number,
          ce.name AS centre_name, ce.district, s.exam_day AS day, s.shift_number AS shift,
          s.starts_at::text, s.ends_at::text
        FROM candidates c JOIN allocations a ON a.candidate_id = c.id
        JOIN centres ce ON ce.id = a.centre_id JOIN shifts s ON s.id = a.shift_id
        WHERE c.id = ${candidateId} AND c.payment_status = 'success'
      `)
      const candidate = result.rows[0] as CandidateDetails | undefined
      if (!candidate || !candidate.roll_number) {
        await tx.execute(sql`UPDATE admit_card_jobs SET status = 'failed', attempts = attempts + 1 WHERE candidate_id = ${candidateId}`)
        return
      }

      await tx.execute(sql`UPDATE admit_card_jobs SET status = 'running', attempts = attempts + 1 WHERE candidate_id = ${candidateId}`)
      const latestVersion = await tx.execute(sql`
        SELECT COALESCE(MAX(card_version), 0)::int AS version FROM admit_cards WHERE candidate_id = ${candidateId}
      `)
      const version = Number(latestVersion.rows[0]?.version || 0) + 1
      const token = crypto.randomBytes(32).toString('base64url')
      const qrUrl = `${process.env.PUBLIC_EXAM_URL || 'http://localhost:3103'}/verify/${token}`
      const cardData = {
        cardType: 'ParikshaHub Admit Card',
        candidateName: candidate.candidate_name,
        candidateEmail: candidate.email,
        candidatePhone: candidate.phone,
        dateOfBirth: candidate.date_of_birth,
        rollNumber: candidate.roll_number,
        applicationId: candidate.id,
        districtPreferences: candidate.districts,
        category: candidate.fee_waived ? 'Person with Disability (PwD)' : 'General',
        fee: candidate.fee_amount,
        centre: candidate.centre_name,
        district: candidate.district,
        examDay: candidate.day,
        shift: candidate.shift,
        timing: `${candidate.starts_at}–${candidate.ends_at}`,
        valid: true,
        version,
      }
      const pdf = await makePdf(cardData, qrUrl, candidate.photo_object_key)
      const objectKey = `admit-cards/${candidateId}/v${version}.pdf`
      await objectStore.send(new PutObjectCommand({
        Bucket: bucket, Key: objectKey, Body: pdf, ContentType: 'application/pdf',
      }))
      await tx.execute(sql`UPDATE admit_cards SET valid = false WHERE candidate_id = ${candidateId} AND valid = true`)
      await tx.execute(sql`
        INSERT INTO admit_cards (id, candidate_id, card_version, object_key, qr_token, valid)
        VALUES (${crypto.randomUUID()}, ${candidateId}, ${version}, ${objectKey}, ${token}, true)
      `)
      await tx.execute(sql`
        UPDATE admit_card_jobs SET status = 'completed', updated_at = now()
        WHERE candidate_id = ${candidateId}
      `)
      const generated = event('admit-card.generated', {
        candidateId,
        cardVersion: version,
        objectKey,
        qrToken: token,
      }, candidateId)
      await tx.execute(sql`
        INSERT INTO outbox (id, event_type, payload) VALUES
        (${generated.id}, ${generated.type}, ${JSON.stringify(generated)}::jsonb)
      `)
    })
  }

  async function makePdf(
    details: Record<string, unknown>,
    qrUrl: string,
    photoObjectKey: string | null,
  ): Promise<Buffer> {
    const qr = await QRCode.toBuffer(qrUrl, { errorCorrectionLevel: 'H', margin: 1, width: 240 })
    let photo: Buffer | undefined
    if (photoObjectKey) {
      const response = await objectStore.send(new GetObjectCommand({ Bucket: bucket, Key: photoObjectKey }))
      if (response.Body) photo = Buffer.from(await response.Body.transformToByteArray())
    }
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 45, info: { Title: `Admit card ${details.rollNumber}` } })
      const buffers: Buffer[] = []
      doc.on('data', (part: Buffer) => buffers.push(part))
      doc.once('error', reject)
      doc.once('end', () => resolve(Buffer.concat(buffers)))
      doc.font('Helvetica-Bold').fontSize(18).text('SAPTAGIRI STATE RECRUITMENT BOARD', { align: 'center' })
      doc.font('Helvetica').fontSize(13).text('WRITTEN EXAMINATION · ADMIT CARD', { align: 'center' })
      doc.moveDown()
      doc.font('Helvetica-Bold').fontSize(15).text(`Roll number: ${details.rollNumber}`, { align: 'center' })
      doc.moveDown()
      const rows = [
        ['Candidate', details.candidateName],
        ['Email', details.candidateEmail],
        ['Phone', details.candidatePhone],
        ['Date of birth', details.dateOfBirth],
        ['Application ID', details.applicationId],
        ['District preferences', (details.districtPreferences as string[]).join(' → ')],
        ['Category', details.category],
        ['Fee', `₹${details.fee}`],
        ['Centre', `${details.centre}, ${details.district}`],
        ['Exam day', details.examDay],
        ['Shift', details.shift],
        ['Timing', details.timing],
      ]
      for (const [label, value] of rows) {
        doc.font('Helvetica-Bold').text(`${label}: `, { continued: true })
        doc.font('Helvetica').text(String(value))
      }
      if (photo) doc.image(photo, 48, 80, { fit: [95, 115], align: 'center', valign: 'center' })
      const qrY = Math.max(doc.y + 20, 590)
      doc.image(qr, 48, qrY, { width: 130, height: 130 })
      doc.font('Helvetica').fontSize(9).text('Scan to verify the current admit-card status.', 190, qrY + 20, { width: 300 })
      doc.end()
    })
  }
}

void main().catch((error: unknown) => {
  console.error('Admit-card worker failed to start:', error)
  process.exitCode = 1
})
