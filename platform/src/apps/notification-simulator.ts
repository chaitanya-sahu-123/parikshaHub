import crypto from 'node:crypto'
import express from 'express'
import { createRedis, startHttp } from '../shared.js'

async function main(): Promise<void> {
  const redis = createRedis()
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.get('/health', async (_req, res) => {
    try {
      await redis.ping()
      res.json({ status: 'ok', simulator: 'sms-whatsapp-vendor', rateLimitPerSecond: 100 })
    } catch {
      res.status(503).json({ status: 'unavailable' })
    }
  })
  app.post('/:channel', async (req, res, next) => {
    try {
      const channel = req.params.channel
      if (channel !== 'sms' && channel !== 'whatsapp') {
        return res.status(404).json({ error: 'Supported channels are sms and whatsapp.' })
      }
      const idempotencyKey = req.header('Idempotency-Key')
      const { recipient, message, silentDropPercent } = req.body as {
        recipient?: string; message?: string; silentDropPercent?: number
      }
      if (!idempotencyKey || !recipient || !message) {
        return res.status(400).json({ error: 'Idempotency-Key, recipient, and message are required.' })
      }
      const key = `vendor:${channel}:${idempotencyKey}`
      const existing = await redis.get(key)
      if (existing) return res.json({ ...JSON.parse(existing), duplicate: true })

      const second = Math.floor(Date.now() / 1000)
      const rateKey = `vendor:rate:${second}`
      const current = await redis.incr(rateKey)
      if (current === 1) await redis.expire(rateKey, 2)
      if (current > 100) return res.status(429).json({ error: 'Simulator rate limit is 100 messages per second.' })

      const dropPercent = Math.max(0, Math.min(100, Number(silentDropPercent ?? process.env.SILENT_DROP_PERCENT ?? 2)))
      const dropped = crypto.randomInt(0, 10000) < dropPercent * 100
      const record = {
        messageId: idempotencyKey,
        channel,
        recipient,
        accepted: true,
        delivered: !dropped,
        silentlyDropped: dropped,
        sentAt: new Date().toISOString(),
      }
      await redis.set(key, JSON.stringify(record))
      res.status(202).json(record)
    } catch (error) {
      next(error)
    }
  })
  app.get('/:channel/messages/:messageId', async (req, res, next) => {
    try {
      const value = await redis.get(`vendor:${req.params.channel}:${req.params.messageId}`)
      if (!value) return res.status(404).json({ error: 'Message not found.' })
      res.json(JSON.parse(value))
    } catch (error) {
      next(error)
    }
  })
  startHttp(Number(process.env.PORT || 3105), app)
  process.on('SIGTERM', () => { void redis.quit() })
}

void main().catch((error: unknown) => {
  console.error('Notification-vendor simulator failed to start:', error)
  process.exitCode = 1
})
