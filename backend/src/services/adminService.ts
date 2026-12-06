import type { DatabaseSync } from 'node:sqlite'
import { getOne } from '../database/db.js'
import { HttpError } from '../domain/validation.js'
import { allocateAutomatically, assignApplication, addCentre, listCentres } from './centreService.js'
import { applicationView, getApplication } from './applicationService.js'
import type { ApplicationRow, ApplicationView } from '../types/models.js'
import type { validateCentre } from '../domain/validation.js'
import { now } from '../utils/http.js'

type CentreInput = ReturnType<typeof validateCentre>

export function createCentre(
  db: DatabaseSync,
  centre: CentreInput,
): ReturnType<typeof listCentres> {
  addCentre(db, centre)
  return listCentres(db)
}

export function verifyAccommodationDocument(
  db: DatabaseSync,
  applicationId: string,
  verified: boolean,
): ApplicationView {
  const application = getApplication(db, applicationId)
  if (!application.accommodation_required) throw new HttpError(409, 'This application has no accommodation request.')
  const hasDocument = getOne<{ id: string }>(
    db,
    "SELECT id FROM uploads WHERE application_id = ? AND kind = 'supporting_document'",
    application.id,
  )
  if (!hasDocument) throw new HttpError(409, 'No supporting document has been uploaded.')

  db.exec('BEGIN')
  try {
    db.prepare('UPDATE applications SET document_verified = ?, updated_at = ? WHERE id = ?')
      .run(verified ? 1 : 0, now(), application.id)
    if (verified) assignAfterVerification(db, application)
    else if (application.centre_id) {
      db.prepare('UPDATE applications SET centre_id = NULL, shift_id = NULL, updated_at = ? WHERE id = ?')
        .run(now(), application.id)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return applicationView(db, getApplication(db, application.id))
}

export function assignCentre(
  db: DatabaseSync,
  applicationId: string,
  centreId: string,
  shiftId: string,
): ApplicationView {
  const application = getApplication(db, applicationId)
  if (application.payment_status !== 'success') {
    throw new HttpError(409, 'A successful payment is required before allocation.')
  }
  assignApplication(db, application, centreId, shiftId)
  return applicationView(db, getApplication(db, application.id))
}

function assignAfterVerification(db: DatabaseSync, application: ApplicationRow): void {
  if (application.payment_status !== 'success') return
  const updated = { ...application, document_verified: 1 }
  allocateAutomatically(db, updated)
}
