import { useState, type FormEvent } from 'react'
import { paymentLabel } from '../../services/api'
import type { Application, Centre } from '../../types'

export function AdminApplication({ application, centres, busy, onReview, onAllocate }: {
  application: Application
  centres: Centre[]
  busy: boolean
  onReview: (application: Application, verified: boolean) => void
  onAllocate: (event: FormEvent<HTMLFormElement>, application: Application) => void
}) {
  const [selectedCentre, setSelectedCentre] = useState(application.allocation?.centreId || '')
  const [selectedShift, setSelectedShift] = useState(application.allocation?.shiftId || '')
  const chosenCentreId = selectedCentre || application.allocation?.centreId || ''
  const chosenCentre = centres.find((centre) => centre.id === chosenCentreId)

  return (
    <article className="admin-application">
      <div className="admin-application-head">
        <div><h3>{application.fullName}</h3><p className="section-label">{application.accountEmail} · {application.preferredCity}</p></div>
        <span className={`status ${application.paymentStatus}`}>{application.feeWaived ? 'Fee waived' : paymentLabel(application.paymentStatus)}</span>
      </div>
      <p className="admin-note">
        {application.candidateCategory} · Disability declared: {application.isDisabled ? 'yes' : 'no'} · Fee: {application.feeWaived ? 'waived' : `₹${application.feeAmount}`}
        {' · '}
        {application.accommodationRequired
          ? `Accommodation requested · document ${application.documentVerified ? 'verified' : 'awaiting review'}`
          : 'No accommodation requested'}
        {' · '}
        {application.allocation ? `Allocated: ${application.allocation.centreName}, ${application.allocation.shiftName}` : 'Not allocated'}
      </p>
      <div className="button-row upload-links">
        {application.uploads.map((upload) => <a className="upload-link" href={`/api/files/${upload.id}`} key={upload.id} target="_blank" rel="noreferrer">
          {upload.kind === 'photo' ? 'Candidate photo' : 'Supporting document'}
        </a>)}
      </div>
      {application.accommodationRequired && <div className="button-row review-actions">
        <button
          className={`button ${application.documentVerified ? 'button-outline' : 'button-success'}`}
          disabled={busy || !application.uploads.some((upload) => upload.kind === 'supporting_document')}
          onClick={() => onReview(application, !application.documentVerified)}
          type="button"
        >{application.documentVerified ? 'Mark document unverified' : 'Verify supporting document'}</button>
      </div>}
      <div className="admin-controls">
        <p className="admin-note">Assign or change a centre and shift. Payment and verified accommodation documents are required.</p>
        <form className="form-grid assignment-form" onSubmit={(event) => onAllocate(event, application)}>
          <label>Centre
            <select
              name="centreId"
              value={chosenCentreId}
              onChange={(event) => {
                setSelectedCentre(event.target.value)
                setSelectedShift('')
              }}
              required
            >
              <option value="" disabled>Choose centre</option>
              {centres.map((centre) => <option
                key={centre.id}
                value={centre.id}
                disabled={(centre.allocated >= centre.capacity && application.allocation?.centreId !== centre.id)
                  || (application.accommodationRequired && !centre.accessible)}
              >{centre.name} · {centre.city}{centre.allocated >= centre.capacity && application.allocation?.centreId !== centre.id ? ' (full)' : ''}{application.accommodationRequired && !centre.accessible ? ' (not accessible)' : ''}</option>)}
            </select>
          </label>
          <label>Shift
            <select name="shiftId" value={selectedShift} onChange={(event) => setSelectedShift(event.target.value)} required>
              <option value="" disabled>Choose shift</option>
              {(chosenCentre?.shifts || []).map((shift) => {
                const seatsLeft = shift.capacity - shift.booked + (application.allocation?.shiftId === shift.id ? 1 : 0)
                return <option
                  key={shift.id}
                  value={shift.id}
                  disabled={seatsLeft <= 0 || (application.accommodationRequired && !chosenCentre?.accessible)}
                >Day {shift.exam_day} · {chosenCentre?.city} · {shift.name} · {shift.start_time}–{shift.end_time} · {Math.max(0, seatsLeft)} seats left</option>
              })}
            </select>
          </label>
          <button className="button button-primary" disabled={busy || application.paymentStatus !== 'success' || (application.accommodationRequired && !application.documentVerified)} type="submit">
            {application.allocation ? 'Save assignment' : 'Assign centre'}
          </button>
        </form>
      </div>
    </article>
  )
}
