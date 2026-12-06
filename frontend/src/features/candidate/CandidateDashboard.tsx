import { DetailRow } from '../../components/DetailRow'
import { paymentLabel } from '../../services/api'
import type { AdmitCard, Application, Notification } from '../../types'
import { AdmitCardView } from './AdmitCardView'

export function CandidateDashboard({ application, notifications, admitCard, busy, onPayment, onAdmitCard }: {
  application: Application
  notifications: Notification[]
  admitCard: AdmitCard | null
  busy: boolean
  onPayment: (outcome: 'success' | 'failure') => void
  onAdmitCard: (id: string) => void
}) {
  return (
    <>
      <div className="content-grid">
        <section className="card">
          <div className="card-heading">
            <div><p className="section-label">APPLICATION {application.id.slice(0, 8).toUpperCase()}</p><h3>Govt Recruitment Exam application</h3></div>
            <span className={`status ${application.paymentStatus}`}>{application.feeWaived ? 'Fee waived' : paymentLabel(application.paymentStatus)}</span>
          </div>
          <dl className="detail-list">
            <DetailRow label="Candidate" value={application.fullName} />
            {application.rollNumber && <DetailRow label="Roll number" value={application.rollNumber} />}
            <DetailRow label="Date of birth" value={application.dateOfBirth} />
            <DetailRow label="Category" value={application.candidateCategory} />
            <DetailRow label="Person with disability" value={application.isDisabled ? 'Yes' : 'No'} />
            <DetailRow label="Application fee" value={application.feeWaived ? '₹0 · Full waiver' : `₹${application.feeAmount}`} />
            <DetailRow
              label="City preferences"
              value={[application.preferredCity, application.secondPreferredCity, application.thirdPreferredCity].filter(Boolean).join(' → ')}
            />
            <DetailRow label="Accommodation request" value={application.accommodationRequired ? (application.documentVerified ? 'Verified' : 'Pending document review') : 'No'} />
          </dl>
          <div className="button-row upload-links">
            {application.uploads.map((upload) => <a className="upload-link" href={`/api/files/${upload.id}`} key={upload.id} target="_blank" rel="noreferrer">
              {upload.kind === 'photo' ? 'View candidate photo' : 'View supporting document'}
            </a>)}
          </div>
          {(application.paymentStatus === 'pending' || application.paymentStatus === 'failure') && (
            <>
              <hr className="divider" />
              <p className="section-label">STEP 2 OF 3 · PAYMENT</p>
              <p className="muted-copy">Fee payable: ₹{application.feeAmount}. Payment is confirmed only when the callback and status query agree.</p>
              <div className="mock-warning">Demo only: these buttons simulate both payment confirmations. No real payment or SMS is sent.</div>
              <div className="button-row">
                <button className="button button-success" disabled={busy} onClick={() => onPayment('success')} type="button">Simulate ₹500 payment</button>
                <button className="button button-danger" disabled={busy} onClick={() => onPayment('failure')} type="button">Simulate failed payment</button>
              </div>
            </>
          )}
          {application.paymentDiscrepancy && <div className="mock-warning">The gateway callback and status query disagree. Payment remains pending until they match.</div>}
        </section>
        <section className="card">
          <p className="eyebrow">EXAM CENTRE</p>
          <h3>{application.allocation?.centreName || 'Allocation pending'}</h3>
          {application.allocation
            ? <>
                <dl className="detail-list">
                  <DetailRow label="City" value={application.allocation.city} />
                  <DetailRow label="Address" value={application.allocation.address} />
                  <DetailRow label="Exam day and shift" value={`Day ${application.allocation.examDay} · ${application.allocation.shiftName}`} />
                  <DetailRow label="Timing" value={`${application.allocation.startTime} – ${application.allocation.endTime}`} />
                </dl>
                {application.paymentStatus === 'success' && <><hr className="divider" /><button className="button button-primary" onClick={() => onAdmitCard(application.id)} type="button">View admit card</button></>}
              </>
            : <p className="muted-copy">{application.accommodationRequired && !application.documentVerified
                ? 'An admin must review your supporting document before allocation.'
                : 'Your preferred city has no available eligible slot yet. An admin will review and assign an available centre soon.'}</p>}
        </section>
      </div>
      {admitCard && <AdmitCardView admitCard={admitCard} />}
      <section className="card notification-card">
        <p className="eyebrow">SMS NOTIFICATIONS</p><h3>Payment updates</h3>
        <p className="muted-copy">The MVP records what would be sent by SMS. No message is sent to a mobile network.</p>
        {notifications.length
          ? notifications.map((item) => <div className="notification" key={item.id}>{item.message}<time>{new Date(item.created_at).toLocaleString()}</time></div>)
          : <p className="muted-copy">Payment messages will appear here after a payment attempt.</p>}
      </section>
    </>
  )
}
