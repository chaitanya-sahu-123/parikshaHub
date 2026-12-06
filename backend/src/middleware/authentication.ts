import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Request, RequestHandler, Response } from 'express'
import { getOne } from '../database/db.js'
import { HttpError } from '../domain/validation.js'
import type { UserRow } from '../types/models.js'

const SESSION_TTL_SECONDS = 12 * 60 * 60

export function authenticate(db: DatabaseSync): RequestHandler {
  return (req, _res, next) => {
    try {
      const user = findUserFromSession(req, db)
      if (!user) throw new HttpError(401, 'Please sign in to continue.')
      req.user = user
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function optionalAuthentication(db: DatabaseSync): RequestHandler {
  return (req, _res, next) => {
    try {
      const user = findUserFromSession(req, db)
      if (user) req.user = user
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function createSession(db: DatabaseSync, res: Response, userId: string): void {
  const token = crypto.randomBytes(32).toString('base64url')
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(hashToken(token), userId, expiresAt)
  setSessionCookie(res, token, SESSION_TTL_SECONDS)
}

export function endSession(db: DatabaseSync, req: Request, res: Response): void {
  const token = readSessionToken(req)
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
  setSessionCookie(res, '', 0)
}

function findUserFromSession(req: Request, db: DatabaseSync): UserRow | null {
  const token = readSessionToken(req)
  if (!token) return null
  const tokenHash = hashToken(token)
  const session = getOne<UserRow>(db, `
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `, tokenHash, Math.floor(Date.now() / 1000))
  if (!session) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash)
    return null
  }
  return session
}

function readSessionToken(req: Request): string {
  const cookie = (req.headers.cookie || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith('pariksha_session='))
  return cookie ? cookie.slice('pariksha_session='.length) : ''
}

function setSessionCookie(res: Response, token: string, maxAgeSeconds: number): void {
  res.cookie('pariksha_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeSeconds * 1000,
    secure: process.env.NODE_ENV === 'production',
  })
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}
