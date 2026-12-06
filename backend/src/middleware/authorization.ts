import type { NextFunction, Request, Response } from 'express'
import { HttpError } from '../domain/validation.js'

export function requireUser(req: Request): NonNullable<Request['user']> {
  if (!req.user) throw new HttpError(401, 'Please sign in to continue.')
  return req.user
}

export function requireCandidate(req: Request, _res: Response, next: NextFunction): void {
  try {
    if (requireUser(req).role !== 'candidate') {
      throw new HttpError(403, 'This action is only available to candidates.')
    }
    next()
  } catch (error) {
    next(error)
  }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  try {
    if (requireUser(req).role !== 'admin') throw new HttpError(403, 'Admin access is required.')
    next()
  } catch (error) {
    next(error)
  }
}
