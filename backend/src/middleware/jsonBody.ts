import type { Request } from 'express'
import { HttpError, isRecord } from '../domain/validation.js'
import type { JsonRecord } from '../types/models.js'

export function requestBody(req: Request): JsonRecord {
  if (!req.rawBody?.length) throw new HttpError(400, 'A JSON request body is required.')
  const body: unknown = req.body
  if (!isRecord(body)) throw new HttpError(400, 'Request body must be valid JSON.')
  return body
}
