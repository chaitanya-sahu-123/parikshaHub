import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createAdminController } from '../controllers/adminController.js'
import { requireAdmin } from '../middleware/authorization.js'
import { createExamController } from '../controllers/examController.js'

export function createAdminRoutes(db: DatabaseSync): express.Router {
  const router = express.Router()
  const controller = createAdminController(db)
  const examController = createExamController(db)

  router.use(requireAdmin)
  router.post('/centres', controller.createCentre)
  router.patch('/applications/:applicationId/document', controller.verifyDocument)
  router.post('/applications/:applicationId/allocate', controller.allocate)
  router.get('/exam', examController.adminData)
  router.post('/exam/answer-key', examController.publishKey)
  router.post('/exam/applications/:applicationId/responses', examController.saveResponses)
  router.post('/exam/objections/:objectionId/resolve', examController.resolveChallenge)
  router.post('/exam/publish-results', examController.publishResults)
  return router
}
