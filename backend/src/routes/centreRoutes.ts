import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createCentreController } from '../controllers/centreController.js'

export function createCentreRoutes(db: DatabaseSync): express.Router {
  const router = express.Router()
  const controller = createCentreController(db)
  router.get('/', controller.list)
  return router
}
