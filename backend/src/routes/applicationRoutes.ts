import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createApplicationController } from '../controllers/applicationController.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { requireCandidate } from '../middleware/authorization.js'

export function createApplicationRoutes(db: DatabaseSync, uploadDir: string): express.Router {
  const router = express.Router()
  const controller = createApplicationController(db, uploadDir)

  router.get('/', controller.list)
  router.post('/', requireCandidate, asyncHandler(controller.create))
  router.post('/:applicationId/payment', requireCandidate, controller.pay)
  router.get('/:applicationId/admit-card', asyncHandler(controller.admitCard))
  router.get('/:applicationId/admit-card/pdf', asyncHandler(controller.downloadAdmitCard))
  return router
}
