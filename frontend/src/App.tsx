import { useEffect, useState, type FormEvent } from 'react'
import { AdminDashboard } from './features/admin/AdminDashboard'
import { ApplicationForm } from './features/application/ApplicationForm'
import { AuthPanel } from './features/auth/AuthPanel'
import { CandidateDashboard } from './features/candidate/CandidateDashboard'
import { CandidateExamPanel } from './features/candidate/CandidateExamPanel'
import { Footer } from './components/layout/Footer'
import { Header } from './components/layout/Header'
import { Intro } from './components/layout/Intro'
import { NoticeBanner } from './components/layout/NoticeBanner'
import { api, filePayload } from './services/api'
import type { AdmitCard, Application, Centre, Notification, Notice, User } from './types'
import './App.css'

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [application, setApplication] = useState<Application | null>(null)
  const [applications, setApplications] = useState<Application[]>([])
  const [centres, setCentres] = useState<Centre[]>([])
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [admitCard, setAdmitCard] = useState<AdmitCard | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState(false)

  async function loadDashboard(currentUser: User) {
    const [applicationData, centreData] = await Promise.all([
      api<{ applications: Application[] }>('/api/applications'),
      api<{ centres: Centre[] }>('/api/centres'),
    ])
    setCentres(centreData.centres)
    if (currentUser.role === 'admin') {
      setApplications(applicationData.applications)
      setApplication(null)
      setNotifications([])
      return
    }
    setApplication(applicationData.applications[0] || null)
    const notificationData = await api<{ notifications: Notification[] }>('/api/notifications')
    setNotifications(notificationData.notifications)
    setApplications([])
  }

  useEffect(() => {
    let cancelled = false
    async function bootstrap() {
      try {
        const response = await api<{ user: User | null }>('/api/me')
        if (cancelled) return
        setUser(response.user)
        if (!response.user) return

        const [applicationData, centreData] = await Promise.all([
          api<{ applications: Application[] }>('/api/applications'),
          api<{ centres: Centre[] }>('/api/centres'),
        ])
        if (cancelled) return
        setCentres(centreData.centres)
        if (response.user.role === 'admin') {
          setApplications(applicationData.applications)
          return
        }
        setApplication(applicationData.applications[0] || null)
        const notificationData = await api<{ notifications: Notification[] }>('/api/notifications')
        if (!cancelled) setNotifications(notificationData.notifications)
      } catch (error) {
        if (!cancelled) setNotice({ text: (error as Error).message, kind: 'error' })
      }
    }
    void bootstrap()
    return () => { cancelled = true }
  }, [])

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)
    const values = new FormData(event.currentTarget)
    const endpoint = authMode === 'login' ? '/api/login' : '/api/register'
    const body = authMode === 'login'
      ? { email: values.get('email'), password: values.get('password') }
      : {
          name: values.get('name'),
          email: values.get('email'),
          phone: values.get('phone'),
          password: values.get('password'),
        }
    try {
      const response = await api<{ user: User }>(endpoint, { method: 'POST', body: JSON.stringify(body) })
      setUser(response.user)
      await loadDashboard(response.user)
    } catch (error) {
      setNotice({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function handleLogout() {
    try {
      await api('/api/logout', { method: 'POST', body: '{}' })
      setUser(null)
      setApplication(null)
      setApplications([])
      setNotifications([])
      setAdmitCard(null)
      setNotice({ text: 'You have signed out.', kind: 'success' })
    } catch (error) {
      setNotice({ text: (error as Error).message, kind: 'error' })
    }
  }

  async function handleApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)
    const form = event.currentTarget
    const values = new FormData(form)
    const photo = values.get('photo')
    const supportingDocument = values.get('supportingDocument')
    try {
      await api('/api/applications', {
        method: 'POST',
        body: JSON.stringify({
          fullName: values.get('fullName'),
          dateOfBirth: values.get('dateOfBirth'),
          phone: values.get('phone'),
          preferredCity: values.get('preferredCity'),
          secondPreferredCity: values.get('secondPreferredCity'),
          thirdPreferredCity: values.get('thirdPreferredCity'),
          aadhaarNumber: values.get('aadhaarNumber'),
          isDisabled: values.get('isDisabled') === 'yes',
          accommodationRequired: values.get('accommodationRequired') === 'on',
          photo: photo instanceof File && photo.size ? await filePayload(photo) : null,
          supportingDocument: supportingDocument instanceof File && supportingDocument.size
            ? await filePayload(supportingDocument)
            : null,
        }),
      })
      setNotice({ text: 'Application submitted. Next, complete your fee payment.', kind: 'success' })
      if (user) await loadDashboard(user)
    } catch (error) {
      setNotice({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function simulatePayment(outcome: 'success' | 'failure') {
    if (!application) return
    setBusy(true)
    try {
      await api(`/api/applications/${application.id}/payment`, {
        method: 'POST',
        body: JSON.stringify({ outcome }),
      })
      setNotice({
        text: outcome === 'success' ? 'Payment succeeded in demo mode.' : 'Payment failure recorded in demo mode.',
        kind: outcome === 'success' ? 'success' : 'error',
      })
      if (user) await loadDashboard(user)
    } catch (error) {
      setNotice({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function loadAdmitCard(id: string) {
    try {
      const response = await api<{ admitCard: AdmitCard }>(`/api/applications/${id}/admit-card`)
      setAdmitCard(response.admitCard)
    } catch (error) {
      setNotice({ text: (error as Error).message, kind: 'error' })
    }
  }

  return (
    <>
      <Header user={user} onLogout={handleLogout} />
      <main>
        <Intro />
        <NoticeBanner notice={notice} />

        {!user && (
          <AuthPanel authMode={authMode} onModeChange={setAuthMode} onSubmit={handleAuth} busy={busy} />
        )}

        {user?.role === 'candidate' && (
          <section>
            <div className="dashboard-heading">
              <div><p className="eyebrow">CANDIDATE DASHBOARD</p><h2>Hello, {user.name}</h2></div>
              <span className="tag">Govt Recruitment Exam</span>
            </div>
            {!application
              ? <ApplicationForm centres={centres} busy={busy} onSubmit={handleApplication} phone={user.phone} />
              : <CandidateDashboard
                  application={application}
                  notifications={notifications}
                  admitCard={admitCard}
                  busy={busy}
                  onPayment={simulatePayment}
                  onAdmitCard={loadAdmitCard}
                />}
            {application && <CandidateExamPanel
              applicationId={application.id}
              paymentStatus={application.paymentStatus}
              shiftId={application.allocation?.shiftId}
              notify={setNotice}
            />}
          </section>
        )}

        {user?.role === 'admin' && (
          <section>
            <div className="dashboard-heading">
              <div><p className="eyebrow">PORTAL MANAGEMENT</p><h2>Admin dashboard</h2></div>
              <span className="tag tag-dark">Administrator</span>
            </div>
            <AdminDashboard
              applications={applications}
              centres={centres}
              busy={busy}
              setBusy={setBusy}
              reload={() => user && loadDashboard(user)}
              notify={setNotice}
            />
          </section>
        )}
        <Footer />
      </main>
    </>
  )
}

export default App
