import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createApplicationController } from '../controllers/applicationController.js'

export function createFileRoutes(db: DatabaseSync, uploadDir: string): express.Router {
  const router = express.Router()
  const controller = createApplicationController(db, uploadDir)
  router.get('/:fileId', controller.file)
  return router
}
