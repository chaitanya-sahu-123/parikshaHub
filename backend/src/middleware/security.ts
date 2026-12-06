import type { Request, RequestHandler, Response } from 'express'
import { HttpError } from '../domain/validation.js'

export function securityHeaders(_req: Request, res: Response, next: (error?: unknown) => void): void {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  next()
}

export const enforceSameOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.headers.origin
  if (!origin) return next()
  try {
    if (new URL(origin).host !== req.headers.host) {
      return next(new HttpError(403, 'Cross-origin requests are not allowed.'))
    }
  } catch {
    return next(new HttpError(403, 'Cross-origin requests are not allowed.'))
  }
  next()
}
