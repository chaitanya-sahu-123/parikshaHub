import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { NextFunction, Request, Response } from 'express'
import { HttpError } from '../domain/validation.js'
import { requireUser } from '../middleware/authorization.js'
import { requestBody } from '../middleware/jsonBody.js'
import { routeParam } from '../utils/routeParam.js'
import {
  createAdmitCard,
  createApplication,
  getApplicationForUser,
  getOwnedApplication,
  getUpload,
  listApplications,
  listNotifications,
  processPayment,
} from '../services/applicationService.js'
import { generateAdmitCardPdf } from '../services/admitCardPdfService.js'
import { safeFilename, sendJson } from '../utils/http.js'

export function createApplicationController(db: DatabaseSync, uploadDir: string) {
  return {
    list: (req: Request, res: Response): void => {
      sendJson(res, 200, { applications: listApplications(db, requireUser(req)) })
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const application = await createApplication(db, uploadDir, requireUser(req), requestBody(req))
      sendJson(res, 201, { application })
    },

    pay: (req: Request, res: Response): void => {
      const user = requireUser(req)
      const application = getOwnedApplication(db, routeParam(req, 'applicationId'), user)
      const body = requestBody(req)
      const callbackOutcome = body.callbackOutcome ?? body.outcome
      const queryOutcome = body.statusOutcome ?? body.outcome
      if ((callbackOutcome !== 'success' && callbackOutcome !== 'failure')
        || (queryOutcome !== 'success' && queryOutcome !== 'failure')) {
        throw new HttpError(400, 'Provide a success or failure result for both payment confirmations.')
      }
      sendJson(res, 200, {
        application: processPayment(db, application, user.id, callbackOutcome, queryOutcome),
      })
    },

    admitCard: async (req: Request, res: Response): Promise<void> => {
      const application = getApplicationForUser(db, routeParam(req, 'applicationId'), requireUser(req))
      sendJson(res, 200, { admitCard: await createAdmitCard(db, application) })
    },

    downloadAdmitCard: async (req: Request, res: Response): Promise<void> => {
      const application = getApplicationForUser(db, routeParam(req, 'applicationId'), requireUser(req))
      const admitCard = await createAdmitCard(db, application)
      const pdf = await generateAdmitCardPdf(admitCard)
      res.status(200).set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${safeFilename(`admit-card-${admitCard.rollNumber}.pdf`)}"`,
        'Cache-Control': 'private, no-store',
      }).send(pdf)
    },

    notifications: (req: Request, res: Response): void => {
      sendJson(res, 200, { notifications: listNotifications(db, requireUser(req)) })
    },

    file: (req: Request, res: Response, next: NextFunction): void => {
      const user = requireUser(req)
      const file = getUpload(db, routeParam(req, 'fileId'))
      if (!file) throw new HttpError(404, 'File not found.')
      if (user.role !== 'admin' && file.user_id !== user.id) {
        throw new HttpError(403, 'You cannot access this file.')
      }
      const filePath = path.join(uploadDir, file.filename)
      if (!fs.existsSync(filePath)) throw new HttpError(404, 'File not found.')
      res.status(200).set({
        'Content-Type': file.mime_type,
        'Content-Length': String(file.byte_size),
        'Content-Disposition': `inline; filename="${safeFilename(file.original_name)}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      fs.createReadStream(filePath).on('error', next).pipe(res)
    },
  }
}
