import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { getMany, getOne } from '../database/db.js'
import { chooseAllocation } from '../domain/allocation.js'
import { HttpError } from '../domain/validation.js'
import type {
  ApplicationRow,
  CentreRow,
  CentreView,
  ShiftRow,
} from '../types/models.js'
import { now } from '../utils/http.js'

export function listCentres(db: DatabaseSync): CentreView[] {
  const centres = getMany<CentreRow & { allocated: number | bigint }>(db, `
    SELECT c.*,
      (SELECT COUNT(*) FROM applications a WHERE a.centre_id = c.id) AS allocated
    FROM centres c
    ORDER BY c.city, c.name
  `)
  return centres.map((centre) => ({
    ...centre,
    accessible: Boolean(centre.accessible),
    allocated: Number(centre.allocated),
    shifts: getMany<ShiftRow & { booked: number | bigint }>(db, `
      SELECT s.id, s.name, s.start_time, s.end_time, s.capacity, s.exam_day,
        (SELECT COUNT(*) FROM applications a WHERE a.shift_id = s.id) AS booked
      FROM shifts s WHERE s.centre_id = ? ORDER BY s.exam_day, s.start_time
    `, centre.id).map((shift) => ({ ...shift, booked: Number(shift.booked) })),
  }))
}

export function allocateAutomatically(db: DatabaseSync, application: ApplicationRow): boolean {
  const allocation = chooseAllocation(application, listCentres(db))
  if (!allocation) return false
  db.prepare('UPDATE applications SET centre_id = ?, shift_id = ?, updated_at = ? WHERE id = ?')
    .run(allocation.centreId, allocation.shiftId, now(), application.id)
  return true
}

export function allocatePendingApplications(db: DatabaseSync): void {
  const applications = getMany<ApplicationRow>(db, `
    SELECT * FROM applications
    WHERE payment_status = 'success' AND centre_id IS NULL AND shift_id IS NULL
    ORDER BY created_at, id
  `)
  for (const application of applications) allocateAutomatically(db, application)
}

export function addCentre(
  db: DatabaseSync,
  centre: {
    name: string
    city: string
    address: string
    accessible: boolean
    capacity: number
    shifts: Array<{ name: string; startTime: string; endTime: string; capacity: number }>
  },
): void {
  const centreId = crypto.randomUUID()
  db.exec('BEGIN')
  try {
    db.prepare('INSERT INTO centres (id, name, city, address, accessible, capacity) VALUES (?, ?, ?, ?, ?, ?)')
      .run(centreId, centre.name, centre.city, centre.address, centre.accessible ? 1 : 0, centre.capacity)
    const insertShift = db.prepare(`
      INSERT INTO shifts (id, centre_id, name, start_time, end_time, capacity, exam_day)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `)
    for (const shift of centre.shifts) {
      insertShift.run(crypto.randomUUID(), centreId, shift.name, shift.startTime, shift.endTime, shift.capacity)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function assignApplication(
  db: DatabaseSync,
  application: ApplicationRow,
  centreId: string,
  shiftId: string,
): void {
  const centre = getOne<CentreRow>(db, 'SELECT * FROM centres WHERE id = ?', centreId)
  const shift = getOne<ShiftRow>(db, 'SELECT * FROM shifts WHERE id = ? AND centre_id = ?', shiftId, centreId)
  if (!centre || !shift) {
    throw new HttpError(400, 'Select a valid centre and shift.')
  }
  if (application.accommodation_required && !application.document_verified) {
    throw new HttpError(409, 'Verify the supporting document before allocating this candidate.')
  }
  if (application.accommodation_required && !centre.accessible) {
    throw new HttpError(409, 'This candidate requires an accessible centre.')
  }
  const centreAllocated = getOne<{ count: number | bigint }>(db, `
    SELECT COUNT(*) AS count FROM applications
    WHERE centre_id = ? AND id != ?
  `, centre.id, application.id)?.count ?? 0
  if (Number(centreAllocated) >= centre.capacity) {
    throw new HttpError(409, 'This centre is full. Choose another available centre.')
  }
  const booked = getOne<{ count: number | bigint }>(db, `
    SELECT COUNT(*) AS count FROM applications
    WHERE centre_id = ? AND shift_id = ? AND id != ?
  `, centre.id, shift.id, application.id)?.count ?? 0
  if (Number(booked) >= shift.capacity) {
    throw new HttpError(409, 'This shift is full. Choose another available shift.')
  }

  db.prepare('UPDATE applications SET centre_id = ?, shift_id = ?, updated_at = ? WHERE id = ?')
    .run(centre.id, shift.id, now(), application.id)
}
