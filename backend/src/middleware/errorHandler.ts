import type { ErrorRequestHandler } from 'express'
import { HttpError } from '../domain/validation.js'
import { sendJson } from '../utils/http.js'

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof HttpError) {
    sendJson(res, error.statusCode, { error: error.message })
    return
  }
  const parserError = error as { type?: string }
  if (parserError.type === 'entity.too.large') {
    sendJson(res, 413, { error: 'Request is too large.' })
    return
  }
  if (parserError.type === 'entity.parse.failed') {
    sendJson(res, 400, { error: 'Request body must be valid JSON.' })
    return
  }
  console.error(error)
  sendJson(res, 500, { error: 'An unexpected server error occurred.' })
}
