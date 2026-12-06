import fs from 'node:fs'
import express, { type Express, type Request } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { DEFAULT_UPLOAD_DIR, FRONTEND_DIR } from './config/paths.js'
import { createDatabase } from './database/db.js'
import { HttpError } from './domain/validation.js'
import { errorHandler } from './middleware/errorHandler.js'
import { securityHeaders, enforceSameOrigin } from './middleware/security.js'
import { configureAdmin } from './services/authService.js'
import { allocatePendingApplications } from './services/centreService.js'
import { createApiRoutes } from './routes/apiRoutes.js'

const MAX_REQUEST_BYTES = 10 * 1024 * 1024

export type CreateAppOptions = {
  db?: DatabaseSync
  databasePath?: string
  uploadDir?: string
}

export async function createApp(options: CreateAppOptions = {}): Promise<{ app: Express; db: DatabaseSync }> {
  const db = options.db || createDatabase(options.databasePath)
  const uploadDir = options.uploadDir || DEFAULT_UPLOAD_DIR
  fs.mkdirSync(uploadDir, { recursive: true })
  await configureAdmin(db)
  allocatePendingApplications(db)

  const app = express()
  app.disable('x-powered-by')
  app.use(securityHeaders)
  app.use(enforceSameOrigin)
  app.use('/api', express.json({
    limit: MAX_REQUEST_BYTES,
    strict: false,
    type: () => true,
    verify: (req, _res, buffer) => {
      ;(req as Request).rawBody = Buffer.from(buffer)
    },
  }))
  app.use('/api', createApiRoutes(db, uploadDir))
  app.use(express.static(FRONTEND_DIR, { dotfiles: 'deny', fallthrough: true, index: 'index.html' }))
  app.use((req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next(new HttpError(405, 'Method not allowed.'))
    next(new HttpError(404, 'Page not found.'))
  })
  app.use(errorHandler)
  return { app, db }
}
