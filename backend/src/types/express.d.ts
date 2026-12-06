import type { UserRow } from './models.js'

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer
      user?: UserRow
    }
  }
}

export {}
