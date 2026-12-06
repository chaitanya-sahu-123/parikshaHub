import crypto from 'node:crypto'
import express from 'express'
import { sql } from 'drizzle-orm'
import { createBroker, createDatabase, event, startHttp, startOutboxPublisher } from '../shared.js'

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('payments.sql')
  const { connection, channel } = await createBroker()
  await startOutboxPublisher(db, channel, 'outbox')

  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.get('/health', async (_req, res) => {
    try {
      await db.execute(sql`SELECT 1`)
      res.json({ status: 'ok', service: 'payment-simulator' })
    } catch {
      res.status(503).json({ status: 'unavailable' })
    }
  })
  app.get('/charges/:applicationId', async (req, res, next) => {
    try {
      const result = await db.execute(sql`SELECT * FROM charges WHERE application_id = ${req.params.applicationId}`)
      if (!result.rows[0]) return res.status(404).json({ error: 'Charge not found.' })
      res.json({ charge: result.rows[0] })
    } catch (error) {
      next(error)
    }
  })
  app.post('/charges', async (req, res, next) => {
    try {
      const body = req.body as Record<string, unknown>
      const applicationId = typeof body.applicationId === 'string' ? body.applicationId : ''
      const idempotencyKey = req.header('Idempotency-Key') || ''
      if (!applicationId || !idempotencyKey || body.amount !== 500) {
        return res.status(400).json({ error: 'applicationId, Idempotency-Key, and exact fee amount ₹500 are required.' })
      }
      if (body.callbackOutcome !== undefined && !['success', 'failure'].includes(String(body.callbackOutcome))) {
        return res.status(400).json({ error: 'callbackOutcome must be success or failure.' })
      }
      if (body.statusOutcome !== undefined && !['success', 'failure'].includes(String(body.statusOutcome))) {
        return res.status(400).json({ error: 'statusOutcome must be success or failure.' })
      }
      const existing = await db.execute(sql`
        SELECT * FROM charges WHERE idempotency_key = ${idempotencyKey} OR application_id = ${applicationId}
      `)
      let charge = existing.rows[0] as Record<string, unknown> | undefined
      if (!charge) {
        const transactionId = `SIM-${crypto.randomUUID()}`
        const callbackOutcome = body.callbackOutcome === 'failure' ? 'failure' : 'success'
        const statusOutcome = body.statusOutcome === 'failure' ? 'failure' : 'success'
        charge = (await db.transaction(async (tx) => {
          const inserted = await tx.execute(sql`
            INSERT INTO charges (
              id, application_id, idempotency_key, amount, transaction_id, callback_outcome, status_outcome
            ) VALUES (
              ${crypto.randomUUID()}, ${applicationId}, ${idempotencyKey}, 500,
              ${transactionId}, ${callbackOutcome}, ${statusOutcome}
            )
            RETURNING *
          `)
          const callbackCopies = Math.max(1, Math.min(5, Number(body.callbackCopies) || 1))
          const callbackDelayMs = Math.max(0, Math.min(60000, Number(body.callbackDelayMs) || 0))
          const confirmations = [
            ...Array.from({ length: callbackCopies }, (_, index) => ({
              source: 'callback' as const,
              outcome: callbackOutcome,
              delay: callbackDelayMs + index,
            })),
            { source: 'status_query' as const, outcome: statusOutcome, delay: 0 },
          ]
          for (const confirmation of confirmations) {
            const envelope = event('payment.confirmation', {
              transactionId,
              applicationId,
              source: confirmation.source,
              outcome: confirmation.outcome,
              simulatedCallbackDelayMs: confirmation.delay,
            }, applicationId)
            await tx.execute(sql`
              INSERT INTO outbox (id, event_type, payload, available_at)
              VALUES (${envelope.id}, ${envelope.type}, ${JSON.stringify(envelope)}::jsonb,
                now() + (${confirmation.delay} * interval '1 millisecond'))
            `)
          }
          return inserted.rows[0] as Record<string, unknown>
        }))
      }
      const response = {
        transactionId: charge.transaction_id,
        idempotent: existing.rows.length > 0,
        callbackOutcome: charge.callback_outcome,
        statusOutcome: charge.status_outcome,
      }
      if (body.simulateTimeout === true && existing.rows.length === 0) {
        return res.status(504).json({ error: 'Simulated gateway timeout after charge acceptance.', ...response })
      }
      res.status(202).json(response)
    } catch (error) {
      next(error)
    }
  })

  startHttp(Number(process.env.PORT || 3102), app)
  process.on('SIGTERM', () => { void connection.close(); void pool.end() })
}

void main().catch((error: unknown) => {
  console.error('Payment simulator failed to start:', error)
  process.exitCode = 1
})
