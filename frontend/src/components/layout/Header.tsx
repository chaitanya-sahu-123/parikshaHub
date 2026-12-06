import type { User } from '../../types'

export function Header({ user, onLogout }: { user: User | null; onLogout: () => void }) {
  return (
    <header className="topbar">
      <a className="brand" href="/" aria-label="ParikshaHub home">
        <span className="brand-mark" aria-hidden="true">P</span>
        <span>ParikshaHub</span>
      </a>
      <div className="topbar-right">
        <span className="account-label">{user?.email}</span>
        {user && <button className="button button-quiet" onClick={onLogout} type="button">Sign out</button>}
      </div>
    </header>
  )
}
