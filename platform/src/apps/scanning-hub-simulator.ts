import crypto from 'node:crypto'
import express from 'express'
import { startHttp, requiredEnv } from '../shared.js'

async function main(): Promise<void> {
  const examUrl = process.env.EXAM_URL || 'http://exam:3103'
  const app = express()
  app.use(express.json({ limit: '100mb' }))
  app.get('/health', (_req, res) => res.json({ status: 'ok', simulator: 'scanning-hub' }))
  app.post('/upload', async (req, res, next) => {
    try {
      const { batchId: requestedId, sheets, chunkBytes } = req.body as {
        batchId?: string
        sheets?: unknown[]
        chunkBytes?: number
      }
      if (!Array.isArray(sheets) || !sheets.length) return res.status(400).json({ error: 'At least one answer sheet is required.' })
      const batchId = requestedId || crypto.randomUUID()
      const buffer = Buffer.from(JSON.stringify(sheets))
      const size = Math.max(256, Math.min(5 * 1024 * 1024, Number(chunkBytes) || 256 * 1024))
      const chunks: Buffer[] = []
      for (let offset = 0; offset < buffer.length; offset += size) chunks.push(buffer.subarray(offset, offset + size))
      const start = await fetch(`${examUrl}/scan-batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, expectedChunks: chunks.length, expectedSheets: sheets.length }),
      })
      if (!start.ok) return res.status(start.status).json(await start.json())
      const results = []
      for (let index = 0; index < chunks.length; index += 1) {
        const response = await fetch(`${examUrl}/scan-batches/${batchId}/chunks/${index}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataBase64: chunks[index].toString('base64') }),
        })
        const payload = await response.json()
        if (!response.ok) return res.status(response.status).json(payload)
        results.push(payload)
      }
      res.status(202).json({ batchId, chunks: results, checksum: crypto.createHash('sha256').update(buffer).digest('hex') })
    } catch (error) {
      next(error)
    }
  })
  startHttp(Number(process.env.PORT || 3104), app)
}

void main().catch((error: unknown) => {
  console.error('Scanning-hub simulator failed to start:', error)
  process.exitCode = 1
})
