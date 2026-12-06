import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createExamController } from '../controllers/examController.js'
import { requireCandidate } from '../middleware/authorization.js'

export function createExamRoutes(db: DatabaseSync): express.Router {
  const router = express.Router()
  const controller = createExamController(db)
  router.use(requireCandidate)
  router.get('/', controller.candidateData)
  router.post('/objections', controller.challengeQuestion)
  return router
}
