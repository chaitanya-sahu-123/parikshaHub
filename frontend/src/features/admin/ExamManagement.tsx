import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../../services/api'
import type { AdminExamObjection, AdminExamSession, AdminExamData, Notice } from '../../types'

function ResponseEditor({ session, candidate, busy, onSaved, onError }: {
  session: AdminExamSession
  candidate: AdminExamSession['candidates'][number]
  busy: boolean
  onSaved: () => Promise<void>
  onError: (message: string) => void
}) {
  const [answersText, setAnswersText] = useState(JSON.stringify(candidate.answers || {}, null, 2))
  const [saving, setSaving] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    try {
      const answers = JSON.parse(answersText) as unknown
      await api(`/api/admin/exam/applications/${candidate.applicationId}/responses`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      })
      await onSaved()
    } catch (error) {
      onError((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return <form className="exam-response-editor" onSubmit={(event) => { void save(event) }}>
    <div>
      <strong>{candidate.fullName}{candidate.isDemo && <span className="status pending">Demo response</span>}</strong>
      <span>Roll no. {candidate.rollNumber || '—'} · Day {session.examDay}, {session.shiftName}</span>
    </div>
    <label>Recorded responses (JSON: question number to A/B/C/D; omit blanks)
      <textarea value={answersText} onChange={(event) => setAnswersText(event.target.value)} rows={4} disabled={busy || saving || session.key?.status === 'final'} />
    </label>
    {candidate.result && <p className="muted-copy">Rank {candidate.result.rank} · {candidate.result.rawScore.toFixed(2)} marks</p>}
    <button className="button button-outline" disabled={busy || saving || session.key?.status === 'final'} type="submit">
      {saving ? 'Saving…' : candidate.answers ? 'Update responses' : 'Save responses'}
    </button>
  </form>
}

function ObjectionReview({ objection, busy, onResolve }: {
  objection: AdminExamObjection
  busy: boolean
  onResolve: (id: string, decision: 'upheld' | 'rejected', resolution: string, correctedAnswer: string, dropQuestion: boolean) => Promise<void>
}) {
  const [resolution, setResolution] = useState(objection.resolution || '')
  const [correctedAnswer, setCorrectedAnswer] = useState('')
  const [dropQuestion, setDropQuestion] = useState(false)
  const [saving, setSaving] = useState(false)

  async function resolve(decision: 'upheld' | 'rejected') {
    setSaving(true)
    try {
      await onResolve(objection.id, decision, resolution, correctedAnswer, dropQuestion)
    } finally {
      setSaving(false)
    }
  }

  return <form className="exam-objection" onSubmit={(event) => event.preventDefault()}>
    <div>
      <strong>Q{objection.question_number} · {objection.full_name} · {objection.roll_number || 'No roll number'}</strong>
      <span>Candidate response: {objection.candidate_answer || 'Blank'}</span>
      <span>{objection.reason}</span>
    </div>
    {objection.status === 'pending'
      ? <>
          <label>Resolution note
            <textarea value={resolution} onChange={(event) => setResolution(event.target.value)} minLength={5} maxLength={1000} rows={2} required />
          </label>
          <label>Accept an additional answer (A/B/C/D)
            <select value={correctedAnswer} onChange={(event) => setCorrectedAnswer(event.target.value)} disabled={dropQuestion}>
              <option value="">Select if upheld</option>
              {['A', 'B', 'C', 'D'].map((answer) => <option key={answer} value={answer}>{answer}</option>)}
            </select>
          </label>
          <label className="check-row"><input type="checkbox" checked={dropQuestion} onChange={(event) => {
            setDropQuestion(event.target.checked)
            if (event.target.checked) setCorrectedAnswer('')
          }} />Drop the question (+1 to all)</label>
          <div className="button-row">
            <button className="button button-success" disabled={busy || saving || resolution.trim().length < 5 || (!dropQuestion && !correctedAnswer)} onClick={() => void resolve('upheld')} type="button">Uphold challenge</button>
            <button className="button button-outline" disabled={busy || saving || resolution.trim().length < 5} onClick={() => void resolve('rejected')} type="button">Reject challenge</button>
          </div>
        </>
      : <span className="exam-objection-decision">{objection.status}: {objection.resolution}</span>}
  </form>
}

export function ExamManagement({ notify }: { notify: (notice: Notice) => void }) {
  const [data, setData] = useState<AdminExamData | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [busy, setBusy] = useState(false)

  async function reload() {
    try {
      const response = await api<AdminExamData>('/api/admin/exam')
      setData(response)
      setSelectedId((current) => response.sessions.some((session) => sessionId(session) === current)
        ? current
        : response.sessions[0] ? sessionId(response.sessions[0]) : '')
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    }
  }

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const response = await api<AdminExamData>('/api/admin/exam')
        if (!active) return
        setData(response)
        setSelectedId((current) => response.sessions.some((item) => sessionId(item) === current)
          ? current
          : response.sessions[0] ? sessionId(response.sessions[0]) : '')
      } catch (error) {
        if (active) notify({ text: (error as Error).message, kind: 'error' })
      }
    }
    void load()
    return () => { active = false }
  }, [notify])

  const session = data?.sessions.find((item) => sessionId(item) === selectedId)

  async function publishKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session) return
    const values = new FormData(event.currentTarget)
    setBusy(true)
    try {
      const answers = JSON.parse(String(values.get('answers'))) as unknown
      const droppedQuestions = String(values.get('droppedQuestions') || '')
        .split(',').map((item) => item.trim()).filter(Boolean).map(Number)
      await api('/api/admin/exam/answer-key', {
        method: 'POST',
        body: JSON.stringify({ examDay: session.examDay, shiftName: session.shiftName, answers, droppedQuestions }),
      })
      notify({ text: 'Provisional answer key published.', kind: 'success' })
      await reload()
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function resolveObjection(
    id: string,
    decision: 'upheld' | 'rejected',
    resolution: string,
    correctedAnswer: string,
    dropQuestion: boolean,
  ) {
    setBusy(true)
    try {
      await api(`/api/admin/exam/objections/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision, resolution, correctedAnswer: correctedAnswer || undefined, dropQuestion }),
      })
      notify({ text: `Challenge ${decision}.`, kind: 'success' })
      await reload()
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  async function publishResults() {
    if (!session) return
    setBusy(true)
    try {
      const response = await api<{ results: { candidateCount: number } }>('/api/admin/exam/publish-results', {
        method: 'POST',
        body: JSON.stringify({ examDay: session.examDay, shiftName: session.shiftName }),
      })
      notify({ text: `Final results published for ${response.results.candidateCount} candidate(s).`, kind: 'success' })
      await reload()
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return <section className="card exam-admin-card">
    <p className="eyebrow">EXAM ANSWERS & RESULTS</p>
    <h3>Answer key, response sheets and challenges</h3>
    <p className="muted-copy">Demo keys and candidate responses load automatically for paid, allocated candidates. You can review or replace the sample data, review challenges, then release final results for a session.</p>
    {!data?.sessions.length
      ? <p className="muted-copy">Paid candidates must be allocated before exam sessions can be managed.</p>
      : <>
          <label>Exam session
            <select value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>
              {data.sessions.map((item) => <option key={sessionId(item)} value={sessionId(item)}>
                Day {item.examDay} · {item.shiftName} · {item.candidateCount} candidate(s) · {item.responseCount} response(s)
              </option>)}
            </select>
          </label>
          {session && <>
            <form
              className="exam-key-form"
              key={`${selectedId}:${session.key?.version || 0}`}
              onSubmit={publishKey}
            >
              {session.key?.isDemo && <p className="admin-note">DEMO DATA · A sample 150-question key is already loaded. No manual setup is needed to demonstrate this flow.</p>}
              <p className="admin-note">
                Enter a JSON map covering questions 1–150, such as <code>{'{"1":"A","2":["B","C"]}'}</code>.
                For omitted questions, list their numbers as dropped. A dropped question awards everyone one mark.
                Multiple accepted answers can be represented as an array.
              </p>
              <label>Provisional answer key (JSON)
                <textarea
                  name="answers"
                  defaultValue={session.key ? JSON.stringify(session.key.answers, null, 2) : '{}'}
                  rows={8}
                  disabled={busy || session.key?.status === 'final'}
                  required
                />
              </label>
              <label>Dropped question numbers (comma-separated)
                <input
                  name="droppedQuestions"
                  defaultValue={session.key?.droppedQuestions.join(', ') || ''}
                  placeholder="e.g. 12, 47"
                  disabled={busy || session.key?.status === 'final'}
                />
              </label>
              <div className="button-row">
                <button className="button button-primary" disabled={busy || session.key?.status === 'final'} type="submit">
                  {session.key ? 'Update provisional key' : 'Publish provisional key'}
                </button>
                {session.key && <span className={`status ${session.key.status === 'final' ? 'success' : 'pending'}`}>
                  {session.key.status} · v{session.key.version}
                </span>}
              </div>
            </form>

            <div className="exam-admin-section">
              <h4>Candidate responses ({session.responseCount}/{session.candidateCount})</h4>
              <p className="muted-copy">Enter the scanned answers as a JSON map, for example <code>{'{"1":"A","2":"C"}'}</code>. Omit blank responses.</p>
              {session.candidates.map((candidate) => <ResponseEditor
                key={candidate.applicationId}
                session={session}
                candidate={candidate}
                busy={busy}
                onSaved={async () => {
                  notify({ text: 'Candidate responses saved.', kind: 'success' })
                  await reload()
                }}
                onError={(message) => notify({ text: message, kind: 'error' })}
              />)}
            </div>

            <div className="exam-admin-section">
              <h4>Question challenges ({session.objections.filter((item) => item.status === 'pending').length} pending)</h4>
              {!session.objections.length && <p className="muted-copy">No challenges submitted for this session.</p>}
              {session.objections.map((objection) => <ObjectionReview
                key={objection.id}
                objection={objection}
                busy={busy}
                onResolve={resolveObjection}
              />)}
            </div>

            <div className="exam-publish-results">
              <p className="admin-note">Publishing locks the final key and response records for this session. Results use +1 for correct, −0.25 for wrong, 0 for blank, and +1 for a dropped question.</p>
              <button className="button button-success" disabled={busy || session.key?.status !== 'provisional'} onClick={() => void publishResults()} type="button">
                Publish final results
              </button>
            </div>
          </>}
        </>}
  </section>
}

function sessionId(session: Pick<AdminExamSession, 'examDay' | 'shiftName'>): string {
  return `${session.examDay}:${session.shiftName}`
}
