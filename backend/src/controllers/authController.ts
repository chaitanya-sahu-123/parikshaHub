import type { DatabaseSync } from 'node:sqlite'
import type { Request, Response } from 'express'
import { HttpError, validateRegistration } from '../domain/validation.js'
import { createSession, endSession } from '../middleware/authentication.js'
import { requestBody } from '../middleware/jsonBody.js'
import { authenticateCredentials, registerCandidate } from '../services/authService.js'
import type { UserRow } from '../types/models.js'
import { sendJson } from '../utils/http.js'

export function createAuthController(db: DatabaseSync) {
  return {
    register: async (req: Request, res: Response): Promise<void> => {
      const registration = validateRegistration(requestBody(req))
      const user = await registerCandidate(db, registration)
      createSession(db, res, user.id)
      sendJson(res, 201, { user: publicUser(user) })
    },

    login: async (req: Request, res: Response): Promise<void> => {
      const body = requestBody(req)
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
      const password = typeof body.password === 'string' ? body.password : ''
      const user = await authenticateCredentials(email, password, db)
      if (!user) throw new HttpError(401, 'Email or password is incorrect.')
      createSession(db, res, user.id)
      sendJson(res, 200, { user: publicUser(user) })
    },

    logout: (req: Request, res: Response): void => {
      endSession(db, req, res)
      sendJson(res, 200, { ok: true })
    },

    me: (req: Request, res: Response): void => {
      sendJson(res, 200, { user: req.user ? publicUser(req.user) : null })
    },
  }
}

function publicUser(user: UserRow): Pick<UserRow, 'id' | 'name' | 'email' | 'phone' | 'role'> {
  return { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role }
}
