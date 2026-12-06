import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createApplicationController } from '../controllers/applicationController.js'
import { authenticate } from '../middleware/authentication.js'
import { HttpError } from '../domain/validation.js'
import { createAdminRoutes } from './adminRoutes.js'
import { createApplicationRoutes } from './applicationRoutes.js'
import { createAuthRoutes } from './authRoutes.js'
import { createCentreRoutes } from './centreRoutes.js'
import { createFileRoutes } from './fileRoutes.js'
import { createExamRoutes } from './examRoutes.js'

export function createApiRoutes(db: DatabaseSync, uploadDir: string): express.Router {
  const router = express.Router()
  const applicationController = createApplicationController(db, uploadDir)
  router.use(createAuthRoutes(db))
  router.use(authenticate(db))
  router.use('/centres', createCentreRoutes(db))
  router.use('/applications', createApplicationRoutes(db, uploadDir))
  router.use('/files', createFileRoutes(db, uploadDir))
  router.use('/exam', createExamRoutes(db))
  router.use('/admin', createAdminRoutes(db))
  router.get('/notifications', applicationController.notifications)
  router.use((_req, _res, next) => next(new HttpError(404, 'Endpoint not found.')))
  return router
}
