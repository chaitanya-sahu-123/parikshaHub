import crypto from 'node:crypto'
import express from 'express'
import { sql } from 'drizzle-orm'
import { consumeWithRetry, createBroker, createDatabase, event, parseMessage, requiredEnv, startHttp, startOutboxPublisher } from '../shared.js'
import type { EventEnvelope } from '../shared.js'

type PaymentEvent = {
  transactionId: string
  applicationId: string
  source: 'callback' | 'status_query'
  outcome: 'success' | 'failure'
}

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('applications.sql')
  const { connection, channel } = await createBroker()
  await startOutboxPublisher(db, channel, 'outbox')

  await consumeWithRetry(channel, 'applications.payment-confirmations', ['payment.confirmation'], async (message) => {
      const envelope = parseMessage<PaymentEvent>(message)
      await applyPaymentEvent(envelope)
    }, { prefetch: 10 })

  const app = express()
  app.use(express.json({ limit: '2mb' }))
  app.get('/health', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`)
      res.json({ status: 'ok', service: 'application-service' })
    } catch {
      res.status(503).json({ status: 'unavailable' })
    }
  })
  app.post('/applications', async (req, res, next) => {
    try {
      const body = req.body as Record<string, unknown>
      const districts = body.districts
      if (!Array.isArray(districts) || districts.length !== 3 || districts.some((value) => typeof value !== 'string' || value.length < 2)) {
        return res.status(400).json({ error: 'Provide exactly three district preferences.' })
      }
      if (new Set(districts.map((district) => String(district).toLowerCase())).size !== 3) {
        return res.status(400).json({ error: 'District preferences must be unique.' })
      }
      if (typeof body.candidateName !== 'string' || typeof body.email !== 'string'
        || typeof body.phone !== 'string' || typeof body.dateOfBirth !== 'string') {
        return res.status(400).json({ error: 'Candidate name, email, phone, and date of birth are required.' })
      }
      const accessibilityRequired = body.accessibilityRequired === true
      const supportingDocumentUploaded = body.supportingDocumentUploaded === true
      const feeWaived = accessibilityRequired && supportingDocumentUploaded
      const id = typeof body.id === 'string' ? body.id : crypto.randomUUID()
      const rollNumber = feeWaived ? newRollNumber() : null
      const feeAmount = feeWaived ? 0 : 500
      const paymentStatus = feeWaived ? 'success' : 'pending'
      const submittedAt = typeof body.submittedAt === 'string' ? body.submittedAt : new Date().toISOString()
      const data = {
        id,
        candidateName: body.candidateName,
        email: body.email,
        phone: body.phone,
        dateOfBirth: body.dateOfBirth,
        districts,
        accessibilityRequired,
        supportingDocumentUploaded,
        photoObjectKey: typeof body.photoObjectKey === 'string' ? body.photoObjectKey : null,
        feeWaived,
        feeAmount,
        paymentStatus,
        rollNumber,
        submittedAt,
      }
      const createdEvent = event('candidate.submitted', data, id)
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO applications (
            id, candidate_name, email, phone, date_of_birth, districts, photo_object_key,
            accessibility_required, fee_waived, fee_amount, payment_status, roll_number, submitted_at
          ) VALUES (
            ${id}, ${body.candidateName}, ${body.email}, ${body.phone}, ${body.dateOfBirth}::date,
            ${districts}, ${data.photoObjectKey}, ${accessibilityRequired}, ${feeWaived},
            ${feeAmount}, ${paymentStatus}, ${rollNumber}, ${submittedAt}::timestamptz
          )
        `)
        await tx.execute(sql`
          INSERT INTO outbox (id, event_type, payload) VALUES
          (${createdEvent.id}, ${createdEvent.type}, ${JSON.stringify(createdEvent)}::jsonb)
        `)
      })
      return res.status(201).json({ application: data })
    } catch (error) {
      next(error)
    }
  })

  app.get('/applications/:id', async (req, res, next) => {
    try {
      const result = await db.execute(sql`SELECT * FROM applications WHERE id = ${req.params.id}`)
      if (!result.rows[0]) return res.status(404).json({ error: 'Application not found.' })
      res.json({ application: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })

  app.post('/applications/:id/pay', async (req, res, next) => {
    try {
      const result = await db.execute(sql`SELECT * FROM applications WHERE id = ${req.params.id}`)
      const application = result.rows[0] as Record<string, unknown> | undefined
      if (!application) return res.status(404).json({ error: 'Application not found.' })
      if (application.fee_waived) return res.json({ status: 'success', feeWaived: true, feeAmount: 0 })
      const response = await fetch(`${requiredEnv('PAYMENT_URL')}/charges`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': String(application.id) },
        body: JSON.stringify({
          applicationId: application.id,
          amount: 500,
          ...req.body,
        }),
      })
      const gatewayResult = await response.json() as Record<string, unknown>
      if (!response.ok) return res.status(response.status).json(gatewayResult)
      res.status(202).json({ status: application.payment_status, gateway: gatewayResult })
    } catch (error) {
      next(error)
    }
  })

  startHttp(Number(process.env.PORT || 3101), app)
  process.on('SIGTERM', () => { void connection.close(); void pool.end() })

  async function applyPaymentEvent(envelope: EventEnvelope<PaymentEvent>): Promise<void> {
    const { transactionId, applicationId, source, outcome } = envelope.data
    await db.transaction(async (tx) => {
      const inserted = await tx.execute(sql`
        INSERT INTO payment_confirmations (event_id, transaction_id, source, outcome)
        VALUES (${envelope.id}, ${transactionId}, ${source}, ${outcome})
        ON CONFLICT (transaction_id, source) DO NOTHING
        RETURNING event_id
      `)
      if (!inserted.rows.length) return
      const update = await tx.execute(sql`
        UPDATE applications SET
          payment_transaction_id = ${transactionId},
          payment_callback = CASE WHEN ${source} = 'callback' THEN ${outcome} ELSE payment_callback END,
          payment_status_query = CASE WHEN ${source} = 'status_query' THEN ${outcome} ELSE payment_status_query END,
          updated_at = now()
        WHERE id = ${applicationId}
        RETURNING *
      `)
      const row = update.rows[0] as Record<string, unknown> | undefined
      if (!row) throw new Error(`Unknown application ${applicationId} in payment confirmation.`)
      if (row.payment_callback === row.payment_status_query && row.payment_callback !== null) {
        const status = row.payment_callback as 'success' | 'failure'
        const rollNumber = status === 'success' ? String(row.roll_number || newRollNumber()) : null
        const settled = await tx.execute(sql`
          UPDATE applications
          SET payment_status = ${status}, roll_number = ${rollNumber}, updated_at = now()
          WHERE id = ${applicationId} AND payment_status = 'pending'
          RETURNING *
        `)
        if (settled.rows.length && status === 'success') {
          const settledRow = settled.rows[0] as Record<string, unknown>
          const paidEvent = event('candidate.paid', {
            id: settledRow.id,
            candidateName: settledRow.candidate_name,
            email: settledRow.email,
            phone: settledRow.phone,
            dateOfBirth: settledRow.date_of_birth,
            photoObjectKey: settledRow.photo_object_key,
            districts: settledRow.districts,
            accessibilityRequired: settledRow.accessibility_required,
            submittedAt: settledRow.submitted_at,
            rollNumber: settledRow.roll_number,
            paymentStatus: settledRow.payment_status,
            feeWaived: settledRow.fee_waived,
            feeAmount: settledRow.fee_amount,
          }, applicationId)
          await tx.execute(sql`
            INSERT INTO outbox (id, event_type, payload) VALUES
            (${paidEvent.id}, ${paidEvent.type}, ${JSON.stringify(paidEvent)}::jsonb)
          `)
        }
      }
    })
  }
}

function newRollNumber(): string {
  return String(crypto.randomInt(1_000_000_000, 10_000_000_000))
}

void main().catch((error: unknown) => {
  console.error('Application service failed to start:', error)
  process.exitCode = 1
})
