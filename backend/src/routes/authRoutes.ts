import express from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { createAuthController } from '../controllers/authController.js'
import { asyncHandler } from '../middleware/asyncHandler.js'
import { optionalAuthentication } from '../middleware/authentication.js'

export function createAuthRoutes(db: DatabaseSync): express.Router {
  const router = express.Router()
  const controller = createAuthController(db)

  router.post('/register', asyncHandler(controller.register))
  router.post('/login', asyncHandler(controller.login))
  router.post('/logout', controller.logout)
  router.get('/me', optionalAuthentication(db), controller.me)
  return router
}
