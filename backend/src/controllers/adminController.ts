import type { DatabaseSync } from 'node:sqlite'
import type { Request, Response } from 'express'
import { HttpError, validateCentre } from '../domain/validation.js'
import { requestBody } from '../middleware/jsonBody.js'
import { assignCentre, createCentre, verifyAccommodationDocument } from '../services/adminService.js'
import { sendJson } from '../utils/http.js'
import { routeParam } from '../utils/routeParam.js'

export function createAdminController(db: DatabaseSync) {
  return {
    createCentre: (req: Request, res: Response): void => {
      const centre = validateCentre(requestBody(req))
      sendJson(res, 201, { centres: createCentre(db, centre) })
    },

    verifyDocument: (req: Request, res: Response): void => {
      const body = requestBody(req)
      if (typeof body.verified !== 'boolean') {
        throw new HttpError(400, 'verified must be true or false.')
      }
      const application = verifyAccommodationDocument(db, routeParam(req, 'applicationId'), body.verified)
      sendJson(res, 200, { application })
    },

    allocate: (req: Request, res: Response): void => {
      const body = requestBody(req)
      if (typeof body.centreId !== 'string' || typeof body.shiftId !== 'string') {
        throw new HttpError(400, 'Select a centre and shift.')
      }
      const application = assignCentre(db, routeParam(req, 'applicationId'), body.centreId, body.shiftId)
      sendJson(res, 200, { application })
    },
  }
}
