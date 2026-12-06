import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createAdminController } from '../controllers/adminController.js'
import { requireAdmin } from '../middleware/authorization.js'

export function createAdminRoutes(db: DatabaseSync): express.Router {
  const router = express.Router()
  const controller = createAdminController(db)

  router.use(requireAdmin)
  router.post('/centres', controller.createCentre)
  router.patch('/applications/:applicationId/document', controller.verifyDocument)
  router.post('/applications/:applicationId/allocate', controller.allocate)
  return router
}
