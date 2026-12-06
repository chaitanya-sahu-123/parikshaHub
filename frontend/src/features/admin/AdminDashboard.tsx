import type { FormEvent } from 'react'
import { api } from '../../services/api'
import type { Application, Centre, Notice } from '../../types'
import { AdminApplication } from './AdminApplication'
import { ExamManagement } from './ExamManagement'

export function AdminDashboard({ applications, centres, busy, setBusy, reload, notify }: {
  applications: Application[]
  centres: Centre[]
  busy: boolean
  setBusy: (busy: boolean) => void
  reload: () => Promise<void>
  notify: (notice: Notice) => void
}) {
  async function addCentre(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    setBusy(true)
    try {
      await api('/api/admin/centres', {
        method: 'POST',
        body: JSON.stringify({
          name: values.get('name'),
          city: values.get('city'),
          address: values.get('address'),
          accessible: values.get('accessible') === 'on',
          capacity: Number(values.get('capacity')),
          shifts: [{
            name: values.get('shiftName'),
            startTime: values.get('startTime'),
            endTime: values.get('endTime'),
            capacity: Number(values.get('capacity')),
          }],
        }),
      })
      notify({ text: 'Centre and shift added.', kind: 'success' })
      await reload()
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function reviewDocument(application: Application, verified: boolean) {
    try {
      await api(`/api/admin/applications/${application.id}/document`, {
        method: 'PATCH',
        body: JSON.stringify({ verified }),
      })
      notify({ text: 'Document review saved.', kind: 'success' })
      await reload()
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    }
  }

  async function allocate(event: FormEvent<HTMLFormElement>, application: Application) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    try {
      await api(`/api/admin/applications/${application.id}/allocate`, {
        method: 'POST',
        body: JSON.stringify({ centreId: values.get('centreId'), shiftId: values.get('shiftId') }),
      })
      notify({ text: 'Centre allocation saved.', kind: 'success' })
      await reload()
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    }
  }

  return (
    <>
      <section className="card">
        <p className="eyebrow">EXAM INFRASTRUCTURE</p><h3>Centres and shifts</h3>
        <div className="centre-grid">
          {centres.map((centre) => <div className="centre-item" key={centre.id}>
            <strong>{centre.name} · {centre.city}</strong>
            <span>{centre.accessible ? 'Accessible' : 'Standard'} centre</span>
            <span>Centre capacity: {centre.allocated}/{centre.capacity} candidates</span>
            {centre.shifts.map((shift) => <span key={shift.id}>Day {shift.exam_day} · {shift.name}: {shift.booked}/{shift.capacity} seats · {shift.start_time}–{shift.end_time}</span>)}
          </div>)}
        </div>
        <hr className="divider" /><h3>Add a centre</h3>
        <form className="form-grid application-form" onSubmit={addCentre}>
          <label>Centre name<input name="name" required minLength={2} maxLength={120} /></label>
          <label>City<input name="city" required minLength={2} maxLength={80} /></label>
          <label className="full-width">Address<input name="address" required minLength={5} maxLength={250} /></label>
          <label>Shift name<input name="shiftName" required minLength={2} maxLength={60} /></label>
          <label>Centre and shift capacity<input name="capacity" type="number" min={1} max={10000} required /></label>
          <label>Start time<input name="startTime" type="time" required /></label>
          <label>End time<input name="endTime" type="time" required /></label>
          <label className="check-row"><input name="accessible" type="checkbox" />Accessible centre</label>
          <button className="button button-primary full-width" type="submit" disabled={busy}>Add centre and shift</button>
        </form>
      </section>
      <section className="card">
        <p className="eyebrow">APPLICATIONS</p><h3>Candidate applications ({applications.length})</h3>
        <div className="admin-list">
          {applications.length === 0 && <p className="muted-copy">No applications have been submitted yet.</p>}
          {applications.map((application) => <AdminApplication
            key={application.id}
            application={application}
            centres={centres}
            busy={busy}
            onReview={reviewDocument}
            onAllocate={allocate}
          />)}
        </div>
      </section>
      <ExamManagement notify={notify} />
    </>
  )
}
