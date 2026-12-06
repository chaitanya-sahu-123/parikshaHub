import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { getOne } from '../database/db.js'
import { HttpError } from '../domain/validation.js'
import type { UserRow, ValidatedRegistration } from '../types/models.js'
import { now } from '../utils/http.js'

function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export async function configureAdmin(db: DatabaseSync): Promise<void> {
  const email = process.env.ADMIN_EMAIL
  const password = process.env.ADMIN_PASSWORD
  if (!email && !password) {
    console.warn('Admin account is not configured. Set ADMIN_EMAIL and ADMIN_PASSWORD to enable admin access.')
    return
  }
  if (!email || !password || password.length < 10) {
    throw new Error('Set both ADMIN_EMAIL and ADMIN_PASSWORD (at least 10 characters) to configure the admin account.')
  }

  const normalizedEmail = email.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('ADMIN_EMAIL must be a valid email address.')
  }
  const existing = getOne<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', normalizedEmail)
  if (existing) return

  const salt = crypto.randomBytes(16)
  const passwordHash = await derivePassword(password, salt)
  db.prepare(`
    INSERT INTO users (id, name, email, phone, password_salt, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'admin', ?)
  `).run(
    crypto.randomUUID(),
    'Administrator',
    normalizedEmail,
    '+10000000000',
    salt.toString('hex'),
    passwordHash.toString('hex'),
    now(),
  )
}

export async function registerCandidate(
  db: DatabaseSync,
  registration: ValidatedRegistration,
): Promise<UserRow> {
  const salt = crypto.randomBytes(16)
  const passwordHash = await derivePassword(registration.password, salt)
  const user: UserRow = {
    id: crypto.randomUUID(),
    ...registration,
    password_salt: salt.toString('hex'),
    password_hash: passwordHash.toString('hex'),
    role: 'candidate',
    created_at: now(),
  }

  try {
    db.prepare(`
      INSERT INTO users (id, name, email, phone, password_salt, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(user.id, user.name, user.email, user.phone, user.password_salt, user.password_hash, user.role, user.created_at)
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.email')) {
      throw new HttpError(409, 'An account with this email already exists.')
    }
    throw error
  }
  return user
}

export async function authenticateCredentials(email: string, password: string, db: DatabaseSync): Promise<UserRow | null> {
  const user = getOne<UserRow>(db, 'SELECT * FROM users WHERE email = ?', email)
  if (!user || !(await verifyPassword(password, user.password_salt, user.password_hash))) return null
  return user
}

async function verifyPassword(password: string, saltHex: string, hashHex: string): Promise<boolean> {
  if (typeof password !== 'string' || password.length > 200) return false
  const calculated = await derivePassword(password, Buffer.from(saltHex, 'hex'))
  const expected = Buffer.from(hashHex, 'hex')
  return calculated.length === expected.length && crypto.timingSafeEqual(calculated, expected)
}
