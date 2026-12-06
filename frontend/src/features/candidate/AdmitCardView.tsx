import { DetailRow } from '../../components/DetailRow'
import type { AdmitCard } from '../../types'

export function AdmitCardView({ admitCard }: { admitCard: AdmitCard }) {
  return (
    <article className="admit-card">
      <div className="admit-card-header"><strong>PARIKSHAHUB · Govt Recruitment Exam</strong><span className="tag">ADMIT CARD</span></div>
      <div className="admit-card-body">
        {admitCard.photoUrl && <img className="admit-photo" src={admitCard.photoUrl} alt={`Photo of ${admitCard.candidateName}`} />}
        <div className="admit-details">
          <dl className="detail-list">
            <DetailRow label="Candidate" value={admitCard.candidateName} />
            <DetailRow label="Roll number" value={admitCard.rollNumber} />
            <DetailRow label="Application ID" value={admitCard.applicationId} />
            <DetailRow label="Email address" value={admitCard.candidateEmail} />
            <DetailRow label="Phone number" value={admitCard.candidatePhone} />
            <DetailRow label="Date of birth" value={admitCard.dateOfBirth} />
            <DetailRow label="Aadhaar number" value={admitCard.aadhaarMasked} />
            <DetailRow label="Category" value={admitCard.candidateCategory} />
            <DetailRow label="Person with disability" value={admitCard.isDisabled ? 'Yes' : 'No'} />
            <DetailRow label="Application fee" value={admitCard.feeWaived ? '₹0 · Full waiver' : `₹${admitCard.feeAmount}`} />
            <DetailRow label="City preferences" value={admitCard.cityPreferences.join(', ')} />
            <DetailRow label="Centre" value={`${admitCard.centre.name}, ${admitCard.centre.city}`} />
            <DetailRow label="Address" value={admitCard.centre.address} />
            <DetailRow label="Exam day and shift" value={`Day ${admitCard.shift.day} · ${admitCard.shift.name}`} />
            <DetailRow label="Timing" value={`${admitCard.shift.startTime} – ${admitCard.shift.endTime}`} />
          </dl>
        </div>
        <div className="admit-card-qr">
          <img src={admitCard.qrCodeDataUrl} alt="QR code containing the admit-card details" />
          <p>Scan to check the details on this admit card.</p>
        </div>
        <a
          className="button button-primary no-print"
          href={`/api/applications/${admitCard.applicationId}/admit-card/pdf`}
        >Download PDF</a>
        <button className="button button-outline no-print" onClick={() => window.print()} type="button">Print</button>
      </div>
    </article>
  )
}
