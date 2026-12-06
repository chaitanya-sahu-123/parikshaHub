import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { getMany, getOne } from '../database/db.js'
import { HttpError } from '../domain/validation.js'
import type { UserRow } from '../types/models.js'
import { now } from '../utils/http.js'

type Answer = 'A' | 'B' | 'C' | 'D'
type AnswerKey = Record<string, Answer | Answer[]>
type CandidateAnswers = Record<string, Answer>
type SessionInput = { examDay: number; shiftName: string }

type AnswerKeyRow = {
  exam_day: number
  shift_name: string
  version: number
  status: 'provisional' | 'final'
  answers_json: string
  dropped_questions_json: string
  is_demo: number
  updated_at: string
  finalized_at: string | null
}

type CandidateExamRow = {
  application_id: string
  full_name: string
  date_of_birth: string
  roll_number: string | null
  exam_day: number
  shift_name: string
  answers_json: string | null
  responses_is_demo: number | null
  result_score: number | null
  correct_answers: number | null
  wrong_answers: number | null
  blank_answers: number | null
  result_rank: number | null
}

function validateSession(input: Record<string, unknown>): SessionInput {
  const examDay = Number(input.examDay)
  const shiftName = typeof input.shiftName === 'string' ? input.shiftName.trim() : ''
  if (!Number.isInteger(examDay) || examDay < 1 || examDay > 2) {
    throw new HttpError(400, 'Exam day must be 1 or 2.')
  }
  if (shiftName.length < 2 || shiftName.length > 60) {
    throw new HttpError(400, 'Shift name must be between 2 and 60 characters.')
  }
  return { examDay, shiftName }
}

function validateQuestionNumber(value: unknown): number {
  const questionNumber = Number(value)
  if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > 150) {
    throw new HttpError(400, 'Question number must be between 1 and 150.')
  }
  return questionNumber
}

function validateAnswerKey(value: unknown, droppedValue: unknown): { answers: AnswerKey; droppedQuestions: number[] } {
  if (!isRecord(value) || !Array.isArray(droppedValue)) {
    throw new HttpError(400, 'Provide an answers object and droppedQuestions array.')
  }
  const answers: AnswerKey = {}
  for (const [question, rawAnswer] of Object.entries(value)) {
    const questionNumber = Number(question)
    if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > 150) {
      throw new HttpError(400, 'Answer-key question numbers must be from 1 to 150.')
    }
    const choices = Array.isArray(rawAnswer) ? rawAnswer : [rawAnswer]
    if (!choices.length || choices.length > 4 || choices.some((answer) => !isAnswer(answer))) {
      throw new HttpError(400, `Question ${question} must have one or more answers from A, B, C, or D.`)
    }
    const normalized = [...new Set(choices as Answer[])].sort()
    answers[String(questionNumber)] = Array.isArray(rawAnswer) ? normalized : normalized[0]
  }
  const droppedQuestions = [...new Set(droppedValue.map(validateQuestionNumber))].sort((a, b) => a - b)
  if (droppedQuestions.some((question) => answers[String(question)] !== undefined)) {
    throw new HttpError(400, 'A dropped question cannot also have an answer in the key.')
  }
  for (let question = 1; question <= 150; question += 1) {
    if (answers[String(question)] === undefined && !droppedQuestions.includes(question)) {
      throw new HttpError(400, `Provide an answer or mark question ${question} as dropped.`)
    }
  }
  return { answers, droppedQuestions }
}

function validateCandidateAnswers(value: unknown): CandidateAnswers {
  if (!isRecord(value)) throw new HttpError(400, 'Provide a responses object keyed by question number.')
  const answers: CandidateAnswers = {}
  for (const [question, answer] of Object.entries(value)) {
    const questionNumber = Number(question)
    if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > 150) {
      throw new HttpError(400, 'Response question numbers must be from 1 to 150.')
    }
    if (answer === null || answer === '') continue
    if (!isAnswer(answer)) throw new HttpError(400, `Response for question ${question} must be A, B, C, D, or blank.`)
    answers[String(questionNumber)] = answer
  }
  return answers
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAnswer(value: unknown): value is Answer {
  return value === 'A' || value === 'B' || value === 'C' || value === 'D'
}

function sessionExists(db: DatabaseSync, session: SessionInput): boolean {
  return Boolean(getOne(
    db,
    'SELECT id FROM shifts WHERE exam_day = ? AND name = ? LIMIT 1',
    session.examDay,
    session.shiftName,
  ))
}

function getAnswerKey(db: DatabaseSync, examDay: number, shiftName: string): AnswerKeyRow | undefined {
  return getOne<AnswerKeyRow>(
    db,
    'SELECT * FROM answer_keys WHERE exam_day = ? AND shift_name = ?',
    examDay,
    shiftName,
  )
}

function parseAnswerKey(row: AnswerKeyRow | undefined) {
  if (!row) return null
  return {
    version: row.version,
    status: row.status,
    answers: JSON.parse(row.answers_json) as AnswerKey,
    droppedQuestions: JSON.parse(row.dropped_questions_json) as number[],
    isDemo: Boolean(row.is_demo),
    updatedAt: row.updated_at,
    finalizedAt: row.finalized_at,
  }
}

function candidateRows(db: DatabaseSync, session: SessionInput): CandidateExamRow[] {
  return getMany<CandidateExamRow>(db, `
    SELECT a.id AS application_id, a.full_name, a.date_of_birth, a.roll_number,
      s.exam_day, s.name AS shift_name, r.answers_json, r.is_demo AS responses_is_demo,
      er.raw_score AS result_score, er.correct_answers, er.wrong_answers,
      er.blank_answers, er.rank AS result_rank
    FROM applications a
    JOIN shifts s ON s.id = a.shift_id
    LEFT JOIN candidate_responses r
      ON r.application_id = a.id AND r.exam_day = s.exam_day AND r.shift_name = s.name
    LEFT JOIN exam_results er
      ON er.application_id = a.id AND er.exam_day = s.exam_day AND er.shift_name = s.name
    WHERE a.payment_status = 'success' AND a.centre_id IS NOT NULL
      AND s.exam_day = ? AND s.name = ?
    ORDER BY a.roll_number, a.id
  `, session.examDay, session.shiftName)
}

function ensureDemoExamData(db: DatabaseSync, session: SessionInput): void {
  let key = getAnswerKey(db, session.examDay, session.shiftName)
  if (!key) {
    db.exec('BEGIN IMMEDIATE')
    try {
      key = getAnswerKey(db, session.examDay, session.shiftName)
      if (!key) {
        const { answers, droppedQuestions } = createDemoAnswerKey()
        db.prepare(`
          INSERT INTO answer_keys (
            exam_day, shift_name, version, status, answers_json, dropped_questions_json,
            is_demo, updated_at, finalized_at
          ) VALUES (?, ?, 1, 'provisional', ?, ?, 1, ?, NULL)
        `).run(
          session.examDay,
          session.shiftName,
          JSON.stringify(answers),
          JSON.stringify(droppedQuestions),
          now(),
        )
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    key = getAnswerKey(db, session.examDay, session.shiftName)
  }
  if (!key || !key.is_demo || key.status !== 'provisional') return

  const candidates = getMany<{ id: string }>(db, `
    SELECT a.id FROM applications a JOIN shifts s ON s.id = a.shift_id
    WHERE a.payment_status = 'success' AND a.centre_id IS NOT NULL
      AND s.exam_day = ? AND s.name = ?
  `, session.examDay, session.shiftName)
  const { answers } = createDemoAnswerKey()
  db.exec('BEGIN IMMEDIATE')
  try {
    const getResponse = db.prepare(`
      SELECT exam_day, shift_name, is_demo FROM candidate_responses WHERE application_id = ?
    `)
    const insertResponse = db.prepare(`
      INSERT INTO candidate_responses (application_id, exam_day, shift_name, answers_json, is_demo, updated_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `)
    const updateResponse = db.prepare(`
      UPDATE candidate_responses SET exam_day = ?, shift_name = ?, answers_json = ?, updated_at = ?
      WHERE application_id = ? AND is_demo = 1
    `)
    for (const candidate of candidates) {
      const existing = getResponse.get(candidate.id) as {
        exam_day: number
        shift_name: string
        is_demo: number
      } | undefined
      if (existing && (!existing.is_demo
        || (existing.exam_day === session.examDay && existing.shift_name === session.shiftName))) continue
      const candidateAnswers = JSON.stringify(createDemoCandidateAnswers(candidate.id, answers))
      if (existing) {
        updateResponse.run(session.examDay, session.shiftName, candidateAnswers, now(), candidate.id)
      } else {
        insertResponse.run(candidate.id, session.examDay, session.shiftName, candidateAnswers, now())
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function createDemoAnswerKey(): { answers: AnswerKey; droppedQuestions: number[] } {
  const choices: Answer[] = ['A', 'B', 'C', 'D']
  const answers: AnswerKey = {}
  for (let question = 1; question <= 150; question += 1) {
    if (question === 75) continue
    answers[String(question)] = choices[(question - 1) % choices.length]
  }
  return { answers, droppedQuestions: [75] }
}

function createDemoCandidateAnswers(applicationId: string, key: AnswerKey): CandidateAnswers {
  const choices: Answer[] = ['A', 'B', 'C', 'D']
  const seed = crypto.createHash('sha256').update(applicationId).digest()[0] % choices.length
  const answers: CandidateAnswers = {}
  for (let question = 1; question <= 150; question += 1) {
    const official = key[String(question)]
    if (!official) continue
    const correct = Array.isArray(official) ? official[0] : official
    if (question !== 1 && (question + seed) % 5 === 0) continue
    answers[String(question)] = question === 1 || (question + seed) % 3 === 0
      ? choices[(choices.indexOf(correct) + 1) % choices.length]
      : correct
  }
  return answers
}

function getObjections(db: DatabaseSync, session: SessionInput) {
  return getMany<{
    id: string
    application_id: string
    full_name: string
    roll_number: string | null
    question_number: number
    candidate_answer: string | null
    reason: string
    status: 'pending' | 'upheld' | 'rejected'
    resolution: string | null
    created_at: string
    resolved_at: string | null
  }>(db, `
    SELECT o.id, o.application_id, a.full_name, a.roll_number, o.question_number,
      o.candidate_answer, o.reason, o.status, o.resolution, o.created_at, o.resolved_at
    FROM answer_objections o JOIN applications a ON a.id = o.application_id
    WHERE o.exam_day = ? AND o.shift_name = ?
    ORDER BY CASE o.status WHEN 'pending' THEN 0 ELSE 1 END, o.created_at, o.question_number
  `, session.examDay, session.shiftName)
}

export function listExamAdminData(db: DatabaseSync) {
  const sessions = getMany<{
    exam_day: number
    shift_name: string
    candidate_count: number
  }>(db, `
    SELECT s.exam_day, s.name AS shift_name, COUNT(DISTINCT a.id) AS candidate_count
    FROM shifts s
    JOIN applications a ON a.shift_id = s.id AND a.payment_status = 'success'
      AND a.centre_id IS NOT NULL
    GROUP BY s.exam_day, s.name
    ORDER BY s.exam_day, s.name
  `)
  sessions.forEach((session) => ensureDemoExamData(db, {
    examDay: session.exam_day,
    shiftName: session.shift_name,
  }))
  return {
    sessions: sessions.map((session) => {
      const identity = { examDay: session.exam_day, shiftName: session.shift_name }
      const key = getAnswerKey(db, identity.examDay, identity.shiftName)
      return {
        examDay: identity.examDay,
        shiftName: identity.shiftName,
        candidateCount: Number(session.candidate_count),
        responseCount: Number(getOne<{ count: number }>(db, `
          SELECT COUNT(DISTINCT r.application_id) AS count
          FROM applications a JOIN shifts s ON s.id = a.shift_id
          LEFT JOIN candidate_responses r
            ON r.application_id = a.id AND r.exam_day = s.exam_day AND r.shift_name = s.name
          WHERE a.payment_status = 'success' AND a.centre_id IS NOT NULL
            AND s.exam_day = ? AND s.name = ?
        `, identity.examDay, identity.shiftName)?.count || 0),
        key: parseAnswerKey(key),
        candidates: candidateRows(db, identity).map((candidate) => ({
          applicationId: candidate.application_id,
          fullName: candidate.full_name,
          rollNumber: candidate.roll_number,
          answers: candidate.answers_json ? JSON.parse(candidate.answers_json) as CandidateAnswers : null,
          isDemo: Boolean(candidate.responses_is_demo),
          result: candidate.result_score === null ? null : {
            rawScore: candidate.result_score,
            correctAnswers: candidate.correct_answers,
            wrongAnswers: candidate.wrong_answers,
            blankAnswers: candidate.blank_answers,
            rank: candidate.result_rank,
          },
        })),
        objections: getObjections(db, identity),
      }
    }),
  }
}

export function getCandidateExamData(db: DatabaseSync, user: UserRow) {
  const application = getOne<{
    id: string
    payment_status: string
    centre_id: string | null
    shift_id: string | null
    exam_day: number | null
    shift_name: string | null
  }>(db, `
    SELECT a.id, a.payment_status, a.centre_id, a.shift_id,
      s.exam_day, s.name AS shift_name
    FROM applications a LEFT JOIN shifts s ON s.id = a.shift_id
    WHERE a.user_id = ?
  `, user.id)
  if (!application) return { available: false, message: 'Submit an exam application first.' }
  if (application.payment_status !== 'success' || !application.centre_id
    || !application.exam_day || !application.shift_name) {
    return { available: false, message: 'Answer keys and response sheets are available after successful payment and centre allocation.' }
  }

  const session = { examDay: application.exam_day, shiftName: application.shift_name }
  ensureDemoExamData(db, session)
  const keyRow = getAnswerKey(db, session.examDay, session.shiftName)
  if (!keyRow) {
    return {
      available: true,
      session,
      key: null,
      responses: null,
      objections: [],
      result: null,
      message: 'The provisional answer key has not been released yet.',
    }
  }
  const response = getOne<{ answers_json: string; is_demo: number }>(
    db,
    'SELECT answers_json, is_demo FROM candidate_responses WHERE application_id = ? AND exam_day = ? AND shift_name = ?',
    application.id,
    session.examDay,
    session.shiftName,
  )
  const objections = getMany<{
    id: string
    question_number: number
    candidate_answer: string | null
    reason: string
    status: string
    resolution: string | null
    created_at: string
  }>(db, `
    SELECT id, question_number, candidate_answer, reason, status, resolution, created_at
    FROM answer_objections WHERE application_id = ? AND exam_day = ? AND shift_name = ? ORDER BY question_number
  `, application.id, session.examDay, session.shiftName)
  const result = keyRow.status === 'final'
    ? getOne<{
        raw_score: number
        correct_answers: number
        wrong_answers: number
        blank_answers: number
        rank: number
        published_at: string
      }>(db, `
        SELECT raw_score, correct_answers, wrong_answers, blank_answers, rank, published_at
        FROM exam_results WHERE application_id = ? AND exam_day = ? AND shift_name = ?
      `, application.id, session.examDay, session.shiftName)
    : undefined
  const candidateAnswers = response ? JSON.parse(response.answers_json) as CandidateAnswers : null
  const droppedQuestions = new Set(JSON.parse(keyRow.dropped_questions_json) as number[])
  return {
    available: true,
    session,
    key: parseAnswerKey(keyRow),
    responses: candidateAnswers,
    demoData: Boolean(keyRow.is_demo || response?.is_demo),
    preview: keyRow.status === 'provisional' && candidateAnswers
      ? scoreAnswers(candidateAnswers, JSON.parse(keyRow.answers_json) as AnswerKey, droppedQuestions)
      : null,
    objections: objections.map((objection) => ({
      id: objection.id,
      questionNumber: objection.question_number,
      candidateAnswer: objection.candidate_answer,
      reason: objection.reason,
      status: objection.status,
      resolution: objection.resolution,
      createdAt: objection.created_at,
    })),
    result: result ? {
      rawScore: result.raw_score,
      correctAnswers: result.correct_answers,
      wrongAnswers: result.wrong_answers,
      blankAnswers: result.blank_answers,
      rank: result.rank,
      publishedAt: result.published_at,
    } : null,
    message: response ? null : 'Your scanned response sheet has not been entered yet.',
  }
}

export function publishProvisionalKey(db: DatabaseSync, input: Record<string, unknown>) {
  const session = validateSession(input)
  const { answers, droppedQuestions } = validateAnswerKey(input.answers, input.droppedQuestions)
  if (!sessionExists(db, session)) throw new HttpError(404, 'No exam shifts exist for that day and shift.')
  const existing = getAnswerKey(db, session.examDay, session.shiftName)
  if (existing?.status === 'final') throw new HttpError(409, 'Final results are already published for this session.')
  const timestamp = now()
  db.prepare(`
    INSERT INTO answer_keys (
      exam_day, shift_name, version, status, answers_json, dropped_questions_json,
      is_demo, updated_at, finalized_at
    ) VALUES (?, ?, ?, 'provisional', ?, ?, 0, ?, NULL)
    ON CONFLICT (exam_day, shift_name) DO UPDATE SET
      version = answer_keys.version + 1,
      status = 'provisional',
      answers_json = excluded.answers_json,
      dropped_questions_json = excluded.dropped_questions_json,
      is_demo = 0,
      updated_at = excluded.updated_at,
      finalized_at = NULL
  `).run(
    session.examDay,
    session.shiftName,
    existing ? existing.version + 1 : 1,
    JSON.stringify(answers),
    JSON.stringify(droppedQuestions),
    timestamp,
  )
  return { session, key: parseAnswerKey(getAnswerKey(db, session.examDay, session.shiftName)) }
}

export function saveCandidateResponses(
  db: DatabaseSync,
  applicationId: string,
  value: unknown,
): { applicationId: string; examDay: number; shiftName: string; answers: CandidateAnswers } {
  const answers = validateCandidateAnswers(value)
  const application = getOne<{ payment_status: string; centre_id: string | null; exam_day: number; shift_name: string }>(
    db,
    `SELECT a.payment_status, a.centre_id, s.exam_day, s.name AS shift_name
     FROM applications a JOIN shifts s ON s.id = a.shift_id WHERE a.id = ?`,
    applicationId,
  )
  if (!application || application.payment_status !== 'success' || !application.centre_id) {
    throw new HttpError(409, 'A paid, allocated application is required before entering responses.')
  }
  const key = getAnswerKey(db, application.exam_day, application.shift_name)
  if (!key || key.status !== 'provisional') {
    throw new HttpError(409, 'Responses can only be entered while the answer key is provisional.')
  }
  db.prepare(`
    INSERT INTO candidate_responses (application_id, exam_day, shift_name, answers_json, is_demo, updated_at)
    VALUES (?, ?, ?, ?, 0, ?)
    ON CONFLICT (application_id) DO UPDATE SET
      exam_day = excluded.exam_day, shift_name = excluded.shift_name,
      answers_json = excluded.answers_json, is_demo = 0, updated_at = excluded.updated_at
  `).run(applicationId, application.exam_day, application.shift_name, JSON.stringify(answers), now())
  return { applicationId, examDay: application.exam_day, shiftName: application.shift_name, answers }
}

export function submitAnswerObjection(
  db: DatabaseSync,
  user: UserRow,
  input: Record<string, unknown>,
) {
  const questionNumber = validateQuestionNumber(input.questionNumber)
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (reason.length < 10 || reason.length > 1000) {
    throw new HttpError(400, 'Challenge reason must be between 10 and 1,000 characters.')
  }
  const application = getOne<{ id: string; payment_status: string; centre_id: string | null; exam_day: number; shift_name: string }>(
    db,
    `SELECT a.id, a.payment_status, a.centre_id, s.exam_day, s.name AS shift_name
     FROM applications a JOIN shifts s ON s.id = a.shift_id WHERE a.user_id = ?`,
    user.id,
  )
  if (!application || application.payment_status !== 'success' || !application.centre_id) {
    throw new HttpError(409, 'A paid, allocated application is required to challenge an answer.')
  }
  const key = getAnswerKey(db, application.exam_day, application.shift_name)
  if (!key || key.status !== 'provisional') {
    throw new HttpError(409, 'Challenges are accepted only while the provisional key is open.')
  }
  const officialAnswers = JSON.parse(key.answers_json) as AnswerKey
  const droppedQuestions = JSON.parse(key.dropped_questions_json) as number[]
  if (officialAnswers[String(questionNumber)] === undefined && !droppedQuestions.includes(questionNumber)) {
    throw new HttpError(400, 'This question is not present in the provisional key.')
  }
  if (droppedQuestions.includes(questionNumber)) {
    throw new HttpError(409, 'This question is already marked as dropped.')
  }
  const response = getOne<{ answers_json: string }>(
    db,
    'SELECT answers_json FROM candidate_responses WHERE application_id = ? AND exam_day = ? AND shift_name = ?',
    application.id,
    application.exam_day,
    application.shift_name,
  )
  if (!response) throw new HttpError(409, 'Your response sheet is not available yet.')
  const candidateAnswers = JSON.parse(response.answers_json) as CandidateAnswers
  const existing = getOne<{ id: string }>(
    db,
    `SELECT id FROM answer_objections
     WHERE application_id = ? AND exam_day = ? AND shift_name = ? AND question_number = ?`,
    application.id,
    application.exam_day,
    application.shift_name,
    questionNumber,
  )
  if (existing) throw new HttpError(409, 'You have already challenged this question.')
  const id = crypto.randomUUID()
  db.prepare(`
    INSERT INTO answer_objections (
      id, application_id, exam_day, shift_name, question_number, candidate_answer, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    application.id,
    application.exam_day,
    application.shift_name,
    questionNumber,
    candidateAnswers[String(questionNumber)] || null,
    reason,
    now(),
  )
  return { id, questionNumber, candidateAnswer: candidateAnswers[String(questionNumber)] || null, reason, status: 'pending' }
}

export function resolveAnswerObjection(
  db: DatabaseSync,
  objectionId: string,
  input: Record<string, unknown>,
) {
  const decision = input.decision
  const resolution = typeof input.resolution === 'string' ? input.resolution.trim() : ''
  if (decision !== 'upheld' && decision !== 'rejected') {
    throw new HttpError(400, 'Decision must be upheld or rejected.')
  }
  if (resolution.length < 5 || resolution.length > 1000) {
    throw new HttpError(400, 'Resolution must be between 5 and 1,000 characters.')
  }
  const existingObjection = getOne<{ id: string }>(
    db,
    'SELECT id FROM answer_objections WHERE id = ?',
    objectionId,
  )
  if (!existingObjection) throw new HttpError(404, 'Answer challenge not found.')
  db.exec('BEGIN IMMEDIATE')
  try {
    const objection = getOne<{
      application_id: string
      exam_day: number
      shift_name: string
      question_number: number
      status: string
    }>(db, 'SELECT * FROM answer_objections WHERE id = ?', objectionId)
    if (!objection) throw new HttpError(404, 'Answer challenge not found.')
    if (objection.status !== 'pending') throw new HttpError(409, 'This answer challenge has already been resolved.')
    const key = getAnswerKey(db, objection.exam_day, objection.shift_name)
    if (!key || key.status !== 'provisional') throw new HttpError(409, 'The answer key is no longer provisional.')

    let answers = JSON.parse(key.answers_json) as AnswerKey
    let droppedQuestions = JSON.parse(key.dropped_questions_json) as number[]
    if (decision === 'upheld') {
      const dropQuestion = input.dropQuestion === true
      const correctedAnswer = input.correctedAnswer
      if (dropQuestion === isAnswer(correctedAnswer)) {
        throw new HttpError(400, 'For an upheld challenge, either provide a corrected answer or mark the question as dropped.')
      }
      if (dropQuestion) {
        delete answers[String(objection.question_number)]
        droppedQuestions = [...new Set([...droppedQuestions, objection.question_number])].sort((a, b) => a - b)
      } else if (isAnswer(correctedAnswer)) {
        const current = answers[String(objection.question_number)]
        const accepted = Array.isArray(current) ? current : current ? [current] : []
        const updated = [...new Set([...accepted, correctedAnswer])].sort()
        answers[String(objection.question_number)] = updated.length === 1 ? updated[0] : updated
      } else {
        throw new HttpError(400, 'Corrected answer must be A, B, C, or D.')
      }
      const updatedKey = db.prepare(`
        UPDATE answer_keys SET version = version + 1, answers_json = ?,
          dropped_questions_json = ?, updated_at = ?
        WHERE exam_day = ? AND shift_name = ? AND status = 'provisional'
      `).run(
        JSON.stringify(answers),
        JSON.stringify(droppedQuestions),
        now(),
        objection.exam_day,
        objection.shift_name,
      )
      if (Number(updatedKey.changes) !== 1) throw new HttpError(409, 'The answer key is no longer provisional.')
    }
    const updated = db.prepare(`
      UPDATE answer_objections SET status = ?, resolution = ?, resolved_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(decision, resolution, now(), objectionId)
    if (Number(updated.changes) !== 1) throw new HttpError(409, 'This answer challenge has already been resolved.')
    db.exec('COMMIT')
    return {
      id: objectionId,
      status: decision,
      resolution,
      answerKey: parseAnswerKey(getAnswerKey(db, objection.exam_day, objection.shift_name)),
    }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function publishSessionResults(db: DatabaseSync, input: Record<string, unknown>) {
  const session = validateSession(input)
  ensureDemoExamData(db, session)
  const key = getAnswerKey(db, session.examDay, session.shiftName)
  if (!key) throw new HttpError(409, 'Publish a provisional answer key before results.')
  if (key.status === 'final') throw new HttpError(409, 'Final results have already been published.')
  const pending = getOne<{ count: number }>(
    db,
    "SELECT COUNT(*) AS count FROM answer_objections WHERE exam_day = ? AND shift_name = ? AND status = 'pending'",
    session.examDay,
    session.shiftName,
  )
  if (Number(pending?.count || 0) > 0) throw new HttpError(409, 'Resolve all answer challenges before publishing results.')
  const candidates = candidateRows(db, session)
  if (!candidates.length) throw new HttpError(409, 'There are no paid, allocated candidates for this session.')
  const missingResponses = candidates.filter((candidate) => !candidate.answers_json)
  if (missingResponses.length) {
    throw new HttpError(409, `${missingResponses.length} candidate response sheet(s) are still missing.`)
  }
  const answerKey = JSON.parse(key.answers_json) as AnswerKey
  const droppedQuestions = new Set(JSON.parse(key.dropped_questions_json) as number[])
  const scored = candidates.map((candidate) => scoreCandidate(
    candidate,
    JSON.parse(candidate.answers_json as string) as CandidateAnswers,
    answerKey,
    droppedQuestions,
  ))
  scored.sort((left, right) =>
    right.rawScore - left.rawScore
    || left.wrongAnswers - right.wrongAnswers
    || left.dateOfBirth.localeCompare(right.dateOfBirth)
    || String(left.rollNumber).localeCompare(String(right.rollNumber)),
  )
  const publishedAt = now()
  db.exec('BEGIN IMMEDIATE')
  try {
    const updateKey = db.prepare(`
      UPDATE answer_keys SET status = 'final', finalized_at = ?, updated_at = ?
      WHERE exam_day = ? AND shift_name = ? AND status = 'provisional'
    `).run(publishedAt, publishedAt, session.examDay, session.shiftName)
    if (Number(updateKey.changes) !== 1) throw new HttpError(409, 'The answer key changed before results could be published.')
    const insertResult = db.prepare(`
      INSERT INTO exam_results (
        application_id, exam_day, shift_name, raw_score, correct_answers,
        wrong_answers, blank_answers, rank, published_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    scored.forEach((result, index) => {
      insertResult.run(
        result.applicationId,
        session.examDay,
        session.shiftName,
        result.rawScore,
        result.correctAnswers,
        result.wrongAnswers,
        result.blankAnswers,
        index + 1,
        publishedAt,
      )
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { session, candidateCount: scored.length, publishedAt }
}

function scoreCandidate(
  candidate: CandidateExamRow,
  responses: CandidateAnswers,
  answerKey: AnswerKey,
  droppedQuestions: Set<number>,
) {
  const score = scoreAnswers(responses, answerKey, droppedQuestions)
  return {
    applicationId: candidate.application_id,
    dateOfBirth: candidate.date_of_birth,
    rollNumber: candidate.roll_number,
    ...score,
  }
}

function scoreAnswers(
  responses: CandidateAnswers,
  answerKey: AnswerKey,
  droppedQuestions: Set<number>,
) {
  let rawScore = 0
  let correctAnswers = 0
  let wrongAnswers = 0
  let blankAnswers = 0
  for (let question = 1; question <= 150; question += 1) {
    if (droppedQuestions.has(question)) {
      rawScore += 1
      correctAnswers += 1
      continue
    }
    const response = responses[String(question)]
    if (!response) {
      blankAnswers += 1
      continue
    }
    const correct = answerKey[String(question)]
    const acceptedAnswers = Array.isArray(correct) ? correct : [correct]
    if (acceptedAnswers.includes(response)) {
      rawScore += 1
      correctAnswers += 1
    } else {
      rawScore -= 0.25
      wrongAnswers += 1
    }
  }
  return {
    rawScore: Math.round(rawScore * 100) / 100,
    correctAnswers,
    wrongAnswers,
    blankAnswers,
  }
}
