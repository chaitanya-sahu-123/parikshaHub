export type UserRole = 'candidate' | 'admin'
export type PaymentStatus = 'pending' | 'success' | 'failure'
export type UploadKind = 'photo' | 'supporting_document'
export type JsonRecord = Record<string, unknown>

export type UserRow = {
  id: string
  name: string
  email: string
  phone: string
  password_salt: string
  password_hash: string
  role: UserRole
  created_at: string
}

export type ApplicationRow = {
  id: string
  user_id: string
  exam: string
  full_name: string
  date_of_birth: string
  phone: string
  preferred_city: string
  second_preferred_city: string | null
  third_preferred_city: string | null
  aadhaar_last_four: string | null
  accommodation_required: number
  is_disabled: number
  fee_waived: number
  document_verified: number
  payment_status: PaymentStatus
  payment_callback_status: PaymentStatus | null
  payment_query_status: PaymentStatus | null
  transaction_id: string | null
  roll_number: string | null
  centre_id: string | null
  shift_id: string | null
  created_at: string
  updated_at: string
  account_name?: string
  account_email?: string
}

export type UploadRow = {
  id: string
  filename: string
  original_name: string
  mime_type: string
  byte_size: number
  kind: UploadKind
  user_id: string
  application_id: string
  created_at: string
}

export type CentreRow = {
  id: string
  name: string
  city: string
  address: string
  accessible: number
  capacity: number
}

export type ShiftRow = {
  id: string
  name: string
  start_time: string
  end_time: string
  capacity: number
  exam_day: number
  booked?: number
}

export type CentreView = Omit<CentreRow, 'accessible'> & {
  accessible: boolean
  allocated: number
  shifts: Array<ShiftRow & { booked: number }>
}

export type ApplicationView = {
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
  paymentStatus: PaymentStatus
  transactionId: string | null
  rollNumber: string | null
  createdAt: string
  updatedAt: string
  uploads: Array<{ id: string; kind: UploadKind; originalName: string }>
  accountName?: string
  accountEmail?: string
  allocation?: {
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
}

export type ValidatedRegistration = {
  name: string
  email: string
  phone: string
  password: string
}

export type ValidatedApplication = {
  fullName: string
  dateOfBirth: string
  phone: string
  preferredCity: string
  secondPreferredCity: string
  thirdPreferredCity: string
  aadhaarLastFour: string
  accommodationRequired: boolean
  isDisabled: boolean
}

export type ValidatedUpload = {
  data: Buffer
  mimeType: string
  originalName: string
}

export type Allocation = { centreId: string; shiftId: string }

export type AllocationShift = {
  id: string
  start_time: string
  exam_day: number
  capacity: number
  booked: number
}

export type AllocationCentre = {
  id: string
  name: string
  city: string
  accessible: number | boolean
  capacity: number
  allocated: number
  shifts: AllocationShift[]
}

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
  photoUrl: string | null
  centre: { name: string; city: string; address: string }
  shift: { day: number; name: string; startTime: string; endTime: string }
  feeWaived: boolean
  feeAmount: number
  candidateCategory: string
  qrData: string
  qrCodeDataUrl: string
}
