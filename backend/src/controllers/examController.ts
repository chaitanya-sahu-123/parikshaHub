import type { DatabaseSync } from 'node:sqlite'
import type { Request, Response } from 'express'
import { requestBody } from '../middleware/jsonBody.js'
import { requireUser } from '../middleware/authorization.js'
import {
  getCandidateExamData,
  listExamAdminData,
  publishProvisionalKey,
  publishSessionResults,
  resolveAnswerObjection,
  saveCandidateResponses,
  submitAnswerObjection,
} from '../services/examWorkflowService.js'
import { sendJson } from '../utils/http.js'
import { routeParam } from '../utils/routeParam.js'

export function createExamController(db: DatabaseSync) {
  return {
    candidateData: (req: Request, res: Response): void => {
      sendJson(res, 200, { exam: getCandidateExamData(db, requireUser(req)) })
    },

    challengeQuestion: (req: Request, res: Response): void => {
      sendJson(res, 201, { objection: submitAnswerObjection(db, requireUser(req), requestBody(req)) })
    },

    adminData: (_req: Request, res: Response): void => {
      sendJson(res, 200, listExamAdminData(db))
    },

    publishKey: (req: Request, res: Response): void => {
      sendJson(res, 200, publishProvisionalKey(db, requestBody(req)))
    },

    saveResponses: (req: Request, res: Response): void => {
      const body = requestBody(req)
      sendJson(res, 200, {
        responses: saveCandidateResponses(db, routeParam(req, 'applicationId'), body.answers),
      })
    },

    resolveChallenge: (req: Request, res: Response): void => {
      sendJson(res, 200, {
        objection: resolveAnswerObjection(db, routeParam(req, 'objectionId'), requestBody(req)),
      })
    },

    publishResults: (req: Request, res: Response): void => {
      sendJson(res, 200, { results: publishSessionResults(db, requestBody(req)) })
    },
  }
}
