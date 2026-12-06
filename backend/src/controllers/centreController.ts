import type { DatabaseSync } from 'node:sqlite'
import type { Request, Response } from 'express'
import { listCentres } from '../services/centreService.js'
import { sendJson } from '../utils/http.js'

export function createCentreController(db: DatabaseSync) {
  return {
    list: (_req: Request, res: Response): void => {
      sendJson(res, 200, { centres: listCentres(db) })
    },
  }
}
