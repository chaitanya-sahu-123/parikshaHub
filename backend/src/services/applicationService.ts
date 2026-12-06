import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import QRCode from 'qrcode'
import { generateUniqueRollNumber, getMany, getOne } from '../database/db.js'
import { HttpError, validateApplication, validateUpload } from '../domain/validation.js'
import { allocateAutomatically } from './centreService.js'
import { insertUpload, removeUploadFiles, saveUpload } from './uploadService.js'
import type {
  AdmitCard,
  ApplicationRow,
  ApplicationView,
  UploadRow,
  UserRow,
} from '../types/models.js'
import { now } from '../utils/http.js'

const EXAM_FEE_RUPEES = 500

export function listApplications(db: DatabaseSync, user: UserRow): ApplicationView[] {
  const applications = user.role === 'admin'
    ? getMany<ApplicationRow>(
        db,
        'SELECT a.*, u.name AS account_name, u.email AS account_email FROM applications a JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC',
      )
    : getMany<ApplicationRow>(
        db,
        'SELECT * FROM applications WHERE user_id = ? ORDER BY created_at DESC',
        user.id,
      )
  return applications.map((application) => applicationView(db, application))
}

export async function createApplication(
  db: DatabaseSync,
  uploadDir: string,
  user: UserRow,
  input: Record<string, unknown>,
): Promise<ApplicationView> {
  const details = validateApplication(input)
  const photo = validateUpload(input.photo, 'photo')
  const document = details.accommodationRequired
    ? validateUpload(input.supportingDocument, 'supporting_document')
    : null
  const existing = getOne<{ id: string }>(db, 'SELECT id FROM applications WHERE user_id = ?', user.id)
  if (existing) throw new HttpError(409, 'An application already exists for this account.')

  const applicationId = crypto.randomUUID()
  const photoUpload = await saveUpload(uploadDir, photo, 'photo', user.id, applicationId)
  const documentUpload = document
    ? await saveUpload(uploadDir, document, 'supporting_document', user.id, applicationId)
    : null
  const feeWaived = details.accommodationRequired && Boolean(documentUpload)
  const transactionId = feeWaived ? `WAIVER-${crypto.randomUUID()}` : null
  const rollNumber = feeWaived ? generateUniqueRollNumber(db) : null
  const created = now()

  db.exec('BEGIN')
  try {
    db.prepare(`
      INSERT INTO applications (
        id, user_id, full_name, date_of_birth, phone, preferred_city,
        second_preferred_city, third_preferred_city, aadhaar_last_four,
        accommodation_required, is_disabled, fee_waived, payment_status,
        transaction_id, roll_number, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      applicationId,
      user.id,
      details.fullName,
      details.dateOfBirth,
      details.phone,
      details.preferredCity,
      details.secondPreferredCity,
      details.thirdPreferredCity,
      details.aadhaarLastFour,
      details.accommodationRequired ? 1 : 0,
      details.isDisabled ? 1 : 0,
      feeWaived ? 1 : 0,
      feeWaived ? 'success' : 'pending',
      transactionId,
      rollNumber,
      created,
      created,
    )
    insertUpload(db, photoUpload)
    if (documentUpload) insertUpload(db, documentUpload)
    if (feeWaived) {
      db.prepare(`
        INSERT INTO notifications (id, user_id, application_id, message, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        user.id,
        applicationId,
        'ParikshaHub: Your full exam application fee waiver was granted for the accommodation request and supporting document.',
        created,
      )
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    await removeUploadFiles(uploadDir, [photoUpload, documentUpload])
    throw error
  }

  const application = getOne<ApplicationRow>(db, 'SELECT * FROM applications WHERE id = ?', applicationId)
  if (!application) throw new Error('The saved application could not be loaded.')
  if (feeWaived) allocateAutomatically(db, application)
  return applicationView(db, application)
}

export function getOwnedApplication(db: DatabaseSync, id: string, user: UserRow): ApplicationRow {
  const application = getOne<ApplicationRow>(
    db,
    'SELECT * FROM applications WHERE id = ? AND user_id = ?',
    id,
    user.id,
  )
  if (!application) throw new HttpError(404, 'Application not found.')
  return application
}

export function getApplication(db: DatabaseSync, id: string): ApplicationRow {
  const application = getOne<ApplicationRow>(db, 'SELECT * FROM applications WHERE id = ?', id)
  if (!application) throw new HttpError(404, 'Application not found.')
  return application
}

export function getApplicationForUser(db: DatabaseSync, id: string, user: UserRow): ApplicationRow {
  return user.role === 'admin' ? getApplication(db, id) : getOwnedApplication(db, id, user)
}

export function processPayment(
  db: DatabaseSync,
  application: ApplicationRow,
  userId: string,
  callbackOutcome: 'success' | 'failure',
  queryOutcome: 'success' | 'failure',
): ApplicationView {
  if (application.fee_waived) {
    throw new HttpError(409, 'No payment is due because this application has a full fee waiver.')
  }
  if (application.payment_status === 'success') {
    if (callbackOutcome === 'success' && queryOutcome === 'success') {
      return applicationView(db, application)
    }
    throw new HttpError(409, 'This application has already been confirmed as paid.')
  }

  const transactionId = `MOCK-${crypto.randomUUID()}`
  const outcome = callbackOutcome === queryOutcome ? callbackOutcome : 'pending'
  const rollNumber = outcome === 'success'
    ? application.roll_number || generateUniqueRollNumber(db)
    : application.roll_number
  db.exec('BEGIN')
  try {
    db.prepare(`
      UPDATE applications
      SET payment_status = ?, payment_callback_status = ?, payment_query_status = ?,
        transaction_id = ?, roll_number = ?, updated_at = ?
      WHERE id = ?
    `).run(outcome, callbackOutcome, queryOutcome, transactionId, rollNumber, now(), application.id)
    if (outcome === 'success') {
      const updated = getOne<ApplicationRow>(db, 'SELECT * FROM applications WHERE id = ?', application.id)
      if (updated) allocateAutomatically(db, updated)
    }
    if (outcome !== 'pending') {
      const message = outcome === 'success'
        ? `ParikshaHub: Your Govt Recruitment Exam application fee payment of INR ${EXAM_FEE_RUPEES} was successful. Ref: ${transactionId}.`
        : `ParikshaHub: Your Govt Recruitment Exam application fee payment was unsuccessful. Please try again or contact support. Ref: ${transactionId}.`
      db.prepare(`
        INSERT INTO notifications (id, user_id, application_id, message, created_at) VALUES (?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), userId, application.id, message, now())
    } else {
      db.prepare(`
        INSERT INTO notifications (id, user_id, application_id, message, created_at) VALUES (?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        userId,
        application.id,
        `ParikshaHub: The payment callback and status query disagree. Your payment remains pending; Ref: ${transactionId}.`,
        now(),
      )
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const updated = getOne<ApplicationRow>(db, 'SELECT * FROM applications WHERE id = ?', application.id)
  if (!updated) throw new Error('The updated application could not be loaded.')
  return applicationView(db, updated)
}

export function listNotifications(db: DatabaseSync, user: UserRow): Record<string, unknown>[] {
  return user.role === 'admin'
    ? getMany<Record<string, unknown>>(
        db,
        'SELECT n.*, u.phone FROM notifications n JOIN users u ON u.id = n.user_id ORDER BY n.created_at DESC LIMIT 100',
      )
    : getMany<Record<string, unknown>>(
        db,
        'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC',
        user.id,
      )
}

export async function createAdmitCard(db: DatabaseSync, application: ApplicationRow): Promise<AdmitCard> {
  if (application.payment_status !== 'success' || !application.centre_id || !application.shift_id) {
    throw new HttpError(409, 'Your admit card will be available after successful payment and centre allocation.')
  }
  const details = getOne<ApplicationRow & {
    candidate_email: string
    centre_name: string
    centre_city: string
    centre_address: string
    shift_name: string
    exam_day: number
    start_time: string
    end_time: string
  }>(db, `
    SELECT a.*, u.name AS account_name, u.email AS candidate_email, c.name AS centre_name, c.city AS centre_city,
      c.address AS centre_address, s.name AS shift_name, s.exam_day, s.start_time, s.end_time
    FROM applications a
    JOIN users u ON u.id = a.user_id
    JOIN centres c ON c.id = a.centre_id
    JOIN shifts s ON s.id = a.shift_id
    WHERE a.id = ?
  `, application.id)
  if (!details) throw new Error('The allocated exam details could not be loaded.')
  if (!details.roll_number) throw new Error('The candidate roll number could not be loaded.')
  const photo = getOne<{ id: string }>(
    db,
    "SELECT id FROM uploads WHERE application_id = ? AND kind = 'photo'",
    application.id,
  )
  const candidateCategory = details.is_disabled || details.fee_waived
    ? 'Person with Disability (PwD)'
    : 'General'
  const card = {
    candidateName: details.full_name,
    candidateEmail: details.candidate_email,
    candidatePhone: details.phone,
    applicationId: details.id,
    exam: details.exam,
    dateOfBirth: details.date_of_birth,
    aadhaarMasked: details.aadhaar_last_four
      ? `XXXX-XXXX-${details.aadhaar_last_four}`
      : 'Not provided',
    rollNumber: details.roll_number,
    cityPreferences: [
      details.preferred_city,
      details.second_preferred_city,
      details.third_preferred_city,
    ].filter((city): city is string => Boolean(city)),
    accommodationRequired: Boolean(details.accommodation_required),
    isDisabled: Boolean(details.is_disabled),
    candidateCategory,
    feeWaived: Boolean(details.fee_waived),
    feeAmount: details.fee_waived ? 0 : EXAM_FEE_RUPEES,
    photoUrl: photo ? `/api/files/${photo.id}` : null,
    centre: { name: details.centre_name, city: details.centre_city, address: details.centre_address },
    shift: { day: details.exam_day, name: details.shift_name, startTime: details.start_time, endTime: details.end_time },
  }
  const qrData = JSON.stringify({
    documentType: 'ParikshaHub Admit Card',
    candidateName: card.candidateName,
    candidateEmail: card.candidateEmail,
    candidatePhone: card.candidatePhone,
    applicationId: card.applicationId,
    exam: card.exam,
    dateOfBirth: card.dateOfBirth,
    aadhaarMasked: card.aadhaarMasked,
    rollNumber: card.rollNumber,
    cityPreferences: card.cityPreferences,
    accommodationRequired: card.accommodationRequired,
    isDisabled: card.isDisabled,
    candidateCategory: card.candidateCategory,
    feeWaived: card.feeWaived,
    feeAmount: card.feeAmount,
    centre: card.centre,
    shift: card.shift,
  })
  const qrCodeDataUrl = await QRCode.toDataURL(qrData, {
    errorCorrectionLevel: 'Q',
    margin: 1,
    width: 240,
  })
  return { ...card, qrData, qrCodeDataUrl }
}

export function getUpload(db: DatabaseSync, id: string): UploadRow | undefined {
  return getOne<UploadRow>(db, 'SELECT * FROM uploads WHERE id = ?', id)
}

export function applicationView(db: DatabaseSync, application: ApplicationRow): ApplicationView {
  const view: ApplicationView = {
    id: application.id,
    userId: application.user_id,
    exam: application.exam,
    fullName: application.full_name,
    dateOfBirth: application.date_of_birth,
    phone: application.phone,
    preferredCity: application.preferred_city,
    secondPreferredCity: application.second_preferred_city,
    thirdPreferredCity: application.third_preferred_city,
    accommodationRequired: Boolean(application.accommodation_required),
    isDisabled: Boolean(application.is_disabled),
    candidateCategory: application.is_disabled || application.fee_waived
      ? 'Person with Disability (PwD)'
      : 'General',
    feeWaived: Boolean(application.fee_waived),
    feeAmount: application.fee_waived ? 0 : EXAM_FEE_RUPEES,
    paymentDiscrepancy: Boolean(
      application.payment_callback_status
      && application.payment_query_status
      && application.payment_callback_status !== application.payment_query_status,
    ),
    documentVerified: Boolean(application.document_verified),
    paymentStatus: application.payment_status,
    transactionId: application.transaction_id,
    rollNumber: application.roll_number,
    createdAt: application.created_at,
    updatedAt: application.updated_at,
    uploads: getMany<Pick<UploadRow, 'id' | 'kind'> & { originalName: string }>(
      db,
      'SELECT id, kind, original_name AS originalName FROM uploads WHERE application_id = ?',
      application.id,
    ),
  }
  if (application.account_name) {
    view.accountName = application.account_name
    view.accountEmail = application.account_email
  }
  if (application.centre_id && application.shift_id) {
    const allocation = getOne<{
      centre_id: string
      centre_name: string
      city: string
      address: string
      shift_id: string
      shift_name: string
      exam_day: number
      start_time: string
      end_time: string
    }>(db, `
      SELECT c.id AS centre_id, c.name AS centre_name, c.city, c.address,
        s.id AS shift_id, s.name AS shift_name, s.exam_day, s.start_time, s.end_time
      FROM centres c JOIN shifts s ON s.centre_id = c.id
      WHERE c.id = ? AND s.id = ?
    `, application.centre_id, application.shift_id)
    if (allocation) {
      view.allocation = {
        centreId: allocation.centre_id,
        centreName: allocation.centre_name,
        city: allocation.city,
        address: allocation.address,
        shiftId: allocation.shift_id,
        shiftName: allocation.shift_name,
        examDay: allocation.exam_day,
        startTime: allocation.start_time,
        endTime: allocation.end_time,
      }
    }
  }
  return view
}
