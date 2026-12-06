import { useState, type FormEvent } from 'react'
import { DetailRow } from '../../components/DetailRow'
import type { Centre } from '../../types'

export function ApplicationForm({ centres, busy, onSubmit, phone }: {
  centres: Centre[]
  busy: boolean
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  phone: string
}) {
  const [needsAccommodation, setNeedsAccommodation] = useState(false)
  const [preferredCities, setPreferredCities] = useState(['', '', ''])
  const cities = [...new Set(centres.map((centre) => centre.city))].sort((left, right) => left.localeCompare(right))
  const preferenceNames = ['First', 'Second', 'Third']

  function updatePreferredCity(index: number, city: string) {
    setPreferredCities((current) => current.map((value, currentIndex) => currentIndex === index ? city : value))
  }

  return (
    <div className="content-grid">
      <section className="card">
        <div className="card-heading">
          <div><p className="section-label">STEP 1 OF 3</p><h3>Exam application</h3></div>
          <span className="status pending">Not submitted</span>
        </div>
        <p className="muted-copy">Enter your details carefully. Your chosen city is used for automatic centre allocation when a place is available.</p>
        <form className="form-grid application-form" onSubmit={onSubmit}>
          <label>Candidate name (as on ID)<input name="fullName" required minLength={2} maxLength={100} /></label>
          <label>Date of birth<input name="dateOfBirth" type="date" required /></label>
          <label>Candidate phone<input name="phone" type="tel" defaultValue={phone} required minLength={10} maxLength={16} /></label>
          <label>Are you a person with a disability?
            <select name="isDisabled" required defaultValue="">
              <option value="" disabled>Choose an answer</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
          {preferenceNames.map((name, index) => {
            const fieldName = index === 0 ? 'preferredCity' : `${name.toLowerCase()}PreferredCity`
            return <label key={fieldName}>{name} choice of exam city
              <select
                name={fieldName}
                value={preferredCities[index]}
                onChange={(event) => updatePreferredCity(index, event.target.value)}
                required
              >
                <option value="" disabled>Choose a city</option>
                {cities.map((city) => <option
                  key={city}
                  value={city}
                  disabled={preferredCities.some((selected, selectedIndex) => selectedIndex !== index && selected === city)}
                >{city}</option>)}
              </select>
            </label>
          })}
          <label>Aadhaar number<span className="file-hint">12 digits. Only the last four digits are retained and printed on the admit card.</span><input name="aadhaarNumber" type="text" inputMode="numeric" autoComplete="off" required minLength={12} maxLength={12} pattern="[2-9][0-9]{11}" /></label>
          <label>Candidate photo<span className="file-hint">JPEG, PNG, or WebP; up to 2 MB</span><input name="photo" type="file" accept="image/jpeg,image/png,image/webp" required /></label>
          <label className="check-row"><input name="accommodationRequired" type="checkbox" checked={needsAccommodation} onChange={(event) => setNeedsAccommodation(event.target.checked)} />I need an accommodation or accessible centre</label>
          {needsAccommodation && <label className="full-width">Supporting document<span className="file-hint">PDF, JPEG, or PNG; up to 5 MB. Uploading this with an accommodation request gives a full ₹500 fee waiver. Admin review is still required for allocation.</span><input name="supportingDocument" type="file" accept="application/pdf,image/jpeg,image/png" required /></label>}
          <button className="button button-primary full-width" type="submit" disabled={busy}>Submit application</button>
        </form>
      </section>
      <aside className="card">
        <p className="eyebrow">BEFORE YOU APPLY</p><h3>A few things to know</h3>
        <dl className="detail-list">
          <DetailRow label="Application" value="Only One application per account is Accepted." />
          <DetailRow label="Fee payment" value="₹500. Full waiver for accommodation requests with a supporting document." />
          <DetailRow label="Centre" value="Preferred city and available capacity" />
          <DetailRow label="Support needs" value="Upload a supporting document for review" />
        </dl>
        <p className="fine-print">Centres are allocated by system. If no eligible place is available in your preferred city, an admin will review and assign an available centre.</p>
      </aside>
    </div>
  )
}
