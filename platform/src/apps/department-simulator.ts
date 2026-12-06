import crypto from 'node:crypto'
import express from 'express'
import { createRedis, requiredEnv, startHttp } from '../shared.js'

async function main(): Promise<void> {
  const redis = createRedis()
  const secret = requiredEnv('DEPARTMENT_HMAC_SECRET')
  const app = express()
  app.use(express.json({ limit: '2mb' }))
  app.get('/health', (_req, res) => res.json({ status: 'ok', simulator: 'recruiting-department' }))
  app.post('/notifications', async (req, res, next) => {
    try {
      if (process.env.FAIL_DEPARTMENT_ENDPOINT === 'true' || req.header('x-inject-failure') === 'true') {
        return res.status(503).json({ error: 'Injected department endpoint outage.' })
      }
      const messageId = req.header('Idempotency-Key')
      const providedSignature = req.header('x-signature') || ''
      if (!messageId) return res.status(400).json({ error: 'Idempotency-Key is required.' })
      const expectedSignature = crypto.createHmac('sha256', secret).update(JSON.stringify(req.body)).digest('hex')
      const sameLength = Buffer.byteLength(providedSignature) === Buffer.byteLength(expectedSignature)
      if (!sameLength || !crypto.timingSafeEqual(Buffer.from(providedSignature), Buffer.from(expectedSignature))) {
        return res.status(401).json({ error: 'Invalid department notification signature.' })
      }
      const key = `department:message:${messageId}`
      const inserted = await redis.set(key, JSON.stringify(req.body), 'NX')
      if (!inserted) return res.json({ accepted: true, duplicate: true, messageId })
      res.status(202).json({ accepted: true, duplicate: false, messageId })
    } catch (error) {
      next(error)
    }
  })
  startHttp(Number(process.env.PORT || 3106), app)
  process.on('SIGTERM', () => { void redis.quit() })
}

void main().catch((error: unknown) => {
  console.error('Department simulator failed to start:', error)
  process.exitCode = 1
})
