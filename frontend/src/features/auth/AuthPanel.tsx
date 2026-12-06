import type { FormEvent } from 'react'

type AuthMode = 'login' | 'register'

export function AuthPanel({ authMode, onModeChange, onSubmit, busy }: {
  authMode: AuthMode
  onModeChange: (mode: AuthMode) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  busy: boolean
}) {
  return (
    <section className="panel auth-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">GET STARTED</p><h2>Welcome to ParikshaHub</h2></div>
        <div className="tabs" role="tablist" aria-label="Account options">
          <button className={`tab ${authMode === 'login' ? 'active' : ''}`} onClick={() => onModeChange('login')} type="button">Sign in</button>
          <button className={`tab ${authMode === 'register' ? 'active' : ''}`} onClick={() => onModeChange('register')} type="button">Create account</button>
        </div>
      </div>
      <form className="form-grid" onSubmit={onSubmit}>
        {authMode === 'register' && <>
          <label>Full name<input name="name" autoComplete="name" required minLength={2} maxLength={100} /></label>
          <label>Phone number<input name="phone" type="tel" autoComplete="tel" required minLength={10} maxLength={16} placeholder="+91 9876543210" /></label>
        </>}
        <label>Email address<input name="email" type="email" autoComplete={authMode === 'login' ? 'username' : 'email'} required maxLength={254} /></label>
        <label>Password{authMode === 'register' && <span className="field-hint">At least 10 characters</span>}<input name="password" type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required minLength={authMode === 'register' ? 10 : 1} maxLength={200} /></label>
        <button className="button button-primary full-width" type="submit" disabled={busy}>{authMode === 'login' ? 'Sign in' : 'Create account'}</button>
      </form>
      <p className="fine-print">Your account is for the ParikshaHub MVP. No real payment is collected.</p>
    </section>
  )
}
