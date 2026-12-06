import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../../services/api'
import type { CandidateExam, Notice } from '../../types'

function answerLabel(answer: string | string[] | undefined): string {
  if (Array.isArray(answer)) return answer.join(' / ')
  return answer || '—'
}

export function CandidateExamPanel({ applicationId, paymentStatus, shiftId, notify }: {
  applicationId: string
  paymentStatus: string
  shiftId?: string
  notify: (notice: Notice) => void
}) {
  const [exam, setExam] = useState<CandidateExam | null>(null)
  const [questionNumber, setQuestionNumber] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const response = await api<{ exam: CandidateExam }>('/api/exam')
        if (active) setExam(response.exam)
      } catch (error) {
        if (active) notify({ text: (error as Error).message, kind: 'error' })
      }
    }
    void load()
    return () => { active = false }
  }, [applicationId, paymentStatus, shiftId, notify])

  async function challengeQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    setBusy(true)
    try {
      await api('/api/exam/objections', {
        method: 'POST',
        body: JSON.stringify({
          questionNumber: Number(questionNumber),
          reason: values.get('reason'),
        }),
      })
      notify({ text: 'Your answer-key challenge was submitted.', kind: 'success' })
      setQuestionNumber('')
      form.reset()
      const response = await api<{ exam: CandidateExam }>('/api/exam')
      setExam(response.exam)
    } catch (error) {
      notify({ text: (error as Error).message, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  if (!exam) return null
  if (!exam.available) {
    return <section className="card exam-card"><p className="eyebrow">ANSWER KEY & RESULTS</p><h3>Exam updates</h3><p className="muted-copy">{exam.message}</p></section>
  }

  const key = exam.key
  const responses = exam.responses
  const dropped = new Set(key?.droppedQuestions || [])
  const hasSubmitted = (question: number) => exam.objections?.some((item) => item.questionNumber === question)

  return (
    <section className="card exam-card">
      <p className="eyebrow">ANSWER KEY & RESULTS</p>
      <h3>Day {exam.session?.examDay} · {exam.session?.shiftName}</h3>
      {!key
        ? <p className="muted-copy">{exam.message}</p>
        : <>
            <p className="muted-copy">
              {key.status === 'provisional'
                ? `Provisional answer key · version ${key.version}. Review your recorded responses and challenge a question before results are published.`
                : `Final answer key · version ${key.version}. Results were published ${exam.result?.publishedAt ? new Date(exam.result.publishedAt).toLocaleString() : 'for this exam session'}.`}
            </p>
            {exam.demoData && <p className="admin-note">DEMO DATA · Sample key and responses are loaded automatically so you can demonstrate the exam flow. They are not official exam information.</p>}
            {exam.preview && <div className="exam-result">
              <strong>Provisional score preview · not a final result</strong>
              <div className="exam-result-stats">
                <span>Estimated marks: {exam.preview.rawScore.toFixed(2)}</span>
                <span>Correct: {exam.preview.correctAnswers}</span>
                <span>Wrong: {exam.preview.wrongAnswers}</span>
                <span>Blank: {exam.preview.blankAnswers}</span>
              </div>
            </div>}
            {exam.result && <div className="exam-result">
              <strong>Final result · Rank {exam.result.rank}</strong>
              <div className="exam-result-stats">
                <span>Marks: {exam.result.rawScore.toFixed(2)}</span>
                <span>Correct: {exam.result.correctAnswers}</span>
                <span>Wrong: {exam.result.wrongAnswers}</span>
                <span>Blank: {exam.result.blankAnswers}</span>
              </div>
            </div>}
            {!responses && <p className="muted-copy">{exam.message || 'Your scanned response sheet has not been entered yet.'}</p>}
            <div className="exam-question-scroll">
              <table className="exam-question-table">
                <thead><tr><th>Question</th><th>Provisional / final key</th><th>Your response</th><th>Challenge</th></tr></thead>
                <tbody>
                  {Array.from({ length: 150 }, (_, index) => index + 1).map((question) => {
                    const answer = key.answers[String(question)]
                    const challenged = hasSubmitted(question)
                    return <tr key={question}>
                      <td>{question}</td>
                      <td>{dropped.has(question) ? 'Dropped (+1)' : answerLabel(answer)}</td>
                      <td>{responses ? responses[String(question)] || 'Blank' : 'Not available'}</td>
                      <td>{responses && key.status === 'provisional' && !dropped.has(question) && !challenged
                        ? <button className="button button-quiet" onClick={() => setQuestionNumber(String(question))} type="button">Challenge</button>
                        : challenged ? 'Submitted' : '—'}</td>
                    </tr>
                  })}
                </tbody>
              </table>
            </div>
            {questionNumber && key.status === 'provisional' && responses && <form className="exam-challenge-form" onSubmit={challengeQuestion}>
              <h4>Challenge question {questionNumber}</h4>
              <p className="muted-copy">Your recorded response: {responses[questionNumber] || 'Blank'}</p>
              <label>Reason for challenge
                <textarea name="reason" minLength={10} maxLength={1000} required rows={3} />
              </label>
              <div className="button-row">
                <button className="button button-primary" disabled={busy} type="submit">Submit challenge</button>
                <button className="button button-outline" disabled={busy} onClick={() => setQuestionNumber('')} type="button">Cancel</button>
              </div>
            </form>}
            {Boolean(exam.objections?.length) && <div className="exam-objections">
              <h4>Your challenges</h4>
              {exam.objections?.map((objection) => <div className="exam-objection" key={objection.id}>
                <strong>Question {objection.questionNumber} · {objection.status}</strong>
                <span>{objection.reason}</span>
                {objection.resolution && <span>Decision: {objection.resolution}</span>}
              </div>)}
            </div>}
          </>}
    </section>
  )
}
