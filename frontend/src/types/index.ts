export type User = { id: string; name: string; email: string; phone: string; role: 'candidate' | 'admin' }
export type Upload = { id: string; kind: 'photo' | 'supporting_document'; originalName: string }
export type Allocation = {
  centreId: string
  centreName: string
  city: string
  address: string
  shiftId: string
  shiftName: string
  examDay: number
  startTime: string
  endTime: string
}
export type Application = {
  id: string
  userId: string
  exam: string
  fullName: string
  dateOfBirth: string
  phone: string
  preferredCity: string
  secondPreferredCity: string | null
  thirdPreferredCity: string | null
  accommodationRequired: boolean
  isDisabled: boolean
  candidateCategory: string
  feeWaived: boolean
  feeAmount: number
  paymentDiscrepancy: boolean
  documentVerified: boolean
  paymentStatus: 'pending' | 'success' | 'failure'
  transactionId: string | null
  rollNumber: string | null
  accountName?: string
  accountEmail?: string
  uploads: Upload[]
  allocation?: Allocation
}
export type Shift = { id: string; name: string; start_time: string; end_time: string; exam_day: number; capacity: number; booked: number }
export type Centre = {
  id: string
  name: string
  city: string
  address: string
  accessible: boolean
  capacity: number
  allocated: number
  shifts: Shift[]
}
export type Notification = { id: string; message: string; created_at: string }
export type AdmitCard = {
  candidateName: string
  candidateEmail: string
  candidatePhone: string
  applicationId: string
  exam: string
  dateOfBirth: string
  aadhaarMasked: string
  rollNumber: string
  cityPreferences: string[]
  accommodationRequired: boolean
  isDisabled: boolean
  candidateCategory: string
  photoUrl: string | null
  centre: { name: string; city: string; address: string }
  shift: { day: number; name: string; startTime: string; endTime: string }
  feeWaived: boolean
  feeAmount: number
  qrData: string
  qrCodeDataUrl: string
}
export type ExamAnswer = 'A' | 'B' | 'C' | 'D'
export type ExamAnswers = Record<string, ExamAnswer>
export type AnswerKeyAnswers = Record<string, ExamAnswer | ExamAnswer[]>
export type ExamObjection = {
  id: string
  questionNumber: number
  candidateAnswer: ExamAnswer | null
  reason: string
  status: 'pending' | 'upheld' | 'rejected'
  resolution: string | null
  createdAt: string
}
export type ExamResult = {
  rawScore: number
  correctAnswers: number
  wrongAnswers: number
  blankAnswers: number
  rank: number
  publishedAt?: string
}
export type CandidateExam = {
  available: boolean
  message?: string | null
  session?: { examDay: number; shiftName: string }
  key?: {
    version: number
    status: 'provisional' | 'final'
    isDemo: boolean
    answers: AnswerKeyAnswers
    droppedQuestions: number[]
    updatedAt: string
    finalizedAt: string | null
  } | null
  responses?: ExamAnswers | null
  demoData?: boolean
  preview?: Pick<ExamResult, 'rawScore' | 'correctAnswers' | 'wrongAnswers' | 'blankAnswers'> | null
  objections?: ExamObjection[]
  result?: ExamResult | null
}
export type AdminExamObjection = {
  id: string
  application_id: string
  full_name: string
  roll_number: string | null
  question_number: number
  candidate_answer: ExamAnswer | null
  reason: string
  status: 'pending' | 'upheld' | 'rejected'
  resolution: string | null
  created_at: string
  resolved_at: string | null
}
export type AdminExamSession = {
  examDay: number
  shiftName: string
  candidateCount: number
  responseCount: number
  key: CandidateExam['key']
  candidates: Array<{
    applicationId: string
    fullName: string
    rollNumber: string | null
    answers: ExamAnswers | null
    isDemo: boolean
    result: ExamResult | null
  }>
  objections: AdminExamObjection[]
}
export type AdminExamData = { sessions: AdminExamSession[] }
export type Notice = { text: string; kind: 'success' | 'error' } | null
