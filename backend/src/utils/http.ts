import type { Response } from 'express'

export function sendJson(res: Response, statusCode: number, body: unknown): void {
  res.status(statusCode).set('Cache-Control', 'no-store').json(body)
}

export function now(): string {
  return new Date().toISOString()
}

export function safeFilename(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100)
}
