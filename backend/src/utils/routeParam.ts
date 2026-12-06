import type { Request } from 'express'
import { HttpError } from '../domain/validation.js'

export function routeParam(req: Request, name: string): string {
  const value = req.params[name]
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid route parameter.')
  return value
}
