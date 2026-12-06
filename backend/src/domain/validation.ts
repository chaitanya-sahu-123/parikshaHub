import type {
  JsonRecord,
  ValidatedApplication,
  ValidatedRegistration,
  ValidatedUpload,
} from '../types/models.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_PATTERN = /^\+?[0-9]{10,15}$/

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

export function validateRegistration(input: JsonRecord): ValidatedRegistration {
  const name = cleanText(input.name, 2, 100, 'Name')
  const email = cleanText(input.email, 3, 254, 'Email').toLowerCase()
  const phone = cleanText(input.phone, 10, 16, 'Phone')
  const password = typeof input.password === 'string' ? input.password : ''

  if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, 'Enter a valid email address.')
  if (!PHONE_PATTERN.test(phone)) throw new HttpError(400, 'Enter a valid phone number.')
  if (password.length < 10 || password.length > 200) {
    throw new HttpError(400, 'Password must be between 10 and 200 characters.')
  }
  return { name, email, phone, password }
}

export function validateApplication(input: JsonRecord): ValidatedApplication {
  const fullName = cleanText(input.fullName, 2, 100, 'Full name')
  const dateOfBirth = cleanText(input.dateOfBirth, 10, 10, 'Date of birth')
  const preferredCity = cleanText(input.preferredCity, 2, 80, 'Preferred city')
  const secondPreferredCity = cleanText(input.secondPreferredCity, 2, 80, 'Second preferred city')
  const thirdPreferredCity = cleanText(input.thirdPreferredCity, 2, 80, 'Third preferred city')
  const aadhaarNumber = cleanText(input.aadhaarNumber, 12, 12, 'Aadhaar number')
  const phone = cleanText(input.phone, 10, 16, 'Phone')
  const accommodationRequired = input.accommodationRequired === true
  if (typeof input.isDisabled !== 'boolean') {
    throw new HttpError(400, 'Indicate whether you are a person with a disability.')
  }

  const preferredCities = [preferredCity, secondPreferredCity, thirdPreferredCity]
    .map((city) => city.toLowerCase())
  if (new Set(preferredCities).size !== preferredCities.length) {
    throw new HttpError(400, 'Choose a different city for each preference.')
  }
  if (!/^[2-9]\d{11}$/.test(aadhaarNumber)) {
    throw new HttpError(400, 'Enter a valid 12-digit Aadhaar number.')
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || Number.isNaN(Date.parse(dateOfBirth))) {
    throw new HttpError(400, 'Enter a valid date of birth.')
  }
  if (!PHONE_PATTERN.test(phone)) throw new HttpError(400, 'Enter a valid phone number.')
  if (accommodationRequired && !input.supportingDocument) {
    throw new HttpError(400, 'Upload a supporting document for accommodation requests.')
  }
  if (!input.photo) throw new HttpError(400, 'Upload a candidate photo.')
  return {
    fullName,
    dateOfBirth,
    phone,
    preferredCity,
    secondPreferredCity,
    thirdPreferredCity,
    aadhaarLastFour: aadhaarNumber.slice(-4),
    accommodationRequired,
    isDisabled: input.isDisabled,
  }
}

export function validateUpload(upload: unknown, kind: 'photo' | 'supporting_document'): ValidatedUpload {
  if (!isRecord(upload) || typeof upload.data !== 'string') {
    throw new HttpError(400, `A ${kind === 'photo' ? 'photo' : 'supporting document'} is required.`)
  }

  const allowedTypes = kind === 'photo'
    ? new Set(['image/jpeg', 'image/png', 'image/webp'])
    : new Set(['application/pdf', 'image/jpeg', 'image/png'])
  const mimeType = typeof upload.mimeType === 'string' ? upload.mimeType.toLowerCase() : ''
  if (!allowedTypes.has(mimeType)) {
    throw new HttpError(400, kind === 'photo'
      ? 'Photo must be a JPEG, PNG, or WebP image.'
      : 'Supporting document must be a PDF, JPEG, or PNG file.')
  }

  const data = Buffer.from(upload.data, 'base64')
  if (data.length === 0 || data.length > (kind === 'photo' ? 2 * 1024 * 1024 : 5 * 1024 * 1024)) {
    throw new HttpError(400, kind === 'photo'
      ? 'Photo must be smaller than 2 MB.'
      : 'Supporting document must be smaller than 5 MB.')
  }
  if (data.toString('base64').replace(/=+$/, '') !== upload.data.replace(/=+$/, '')) {
    throw new HttpError(400, 'The uploaded file is invalid.')
  }
  if (!matchesFileSignature(data, mimeType)) {
    throw new HttpError(400, 'The uploaded file content does not match its file type.')
  }
  return {
    data,
    mimeType,
    originalName: cleanText(upload.name || 'upload', 1, 150, 'File name'),
  }
}

export function validateCentre(input: JsonRecord): {
  name: string
  city: string
  address: string
  accessible: boolean
  capacity: number
  shifts: Array<{ name: string; startTime: string; endTime: string; capacity: number }>
} {
  const name = textField(input.name, 2, 120, 'Centre name')
  const city = textField(input.city, 2, 80, 'City')
  const address = textField(input.address, 5, 250, 'Address')
  if (typeof input.accessible !== 'boolean') throw new HttpError(400, 'Set whether this centre is accessible.')
  if (!Array.isArray(input.shifts) || input.shifts.length < 1 || input.shifts.length > 10) {
    throw new HttpError(400, 'Add between 1 and 10 shifts for this centre.')
  }
  const shifts = input.shifts.map((value) => {
    if (!isRecord(value)) throw new HttpError(400, 'Each shift must be an object.')
    const shiftName = textField(value.name, 2, 60, 'Shift name')
    const startTime = textField(value.startTime, 5, 5, 'Shift start time')
    const endTime = textField(value.endTime, 5, 5, 'Shift end time')
    const capacity = Number(value.capacity)
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) || endTime <= startTime) {
      throw new HttpError(400, 'Enter a valid shift time range.')
    }
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10000) {
      throw new HttpError(400, 'Shift capacity must be between 1 and 10,000.')
    }
    return { name: shiftName, startTime, endTime, capacity }
  })
  const shiftCapacity = shifts.reduce((total, shift) => total + shift.capacity, 0)
  const capacity = input.capacity === undefined ? shiftCapacity : Number(input.capacity)
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) {
    throw new HttpError(400, 'Centre capacity must be between 1 and 100,000.')
  }
  if (shiftCapacity > capacity) {
    throw new HttpError(400, 'The combined shift capacity cannot exceed centre capacity.')
  }
  return { name, city, address, accessible: input.accessible, capacity, shifts }
}

export function textField(value: unknown, min: number, max: number, label: string): string {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
    throw new HttpError(400, `${label} must be between ${min} and ${max} characters.`)
  }
  return value.trim()
}

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanText(value: unknown, minLength: number, maxLength: number, label: string): string {
  if (typeof value !== 'string') throw new HttpError(400, `${label} is required.`)
  const cleaned = value.trim()
  if (cleaned.length < minLength || cleaned.length > maxLength) {
    throw new HttpError(400, `${label} must be between ${minLength} and ${maxLength} characters.`)
  }
  return cleaned
}

function matchesFileSignature(data: Buffer, mimeType: string): boolean {
  if (mimeType === 'image/png') return data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  if (mimeType === 'image/jpeg') return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
  if (mimeType === 'image/webp') {
    return data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
  }
  if (mimeType === 'application/pdf') return data.toString('ascii', 0, 5) === '%PDF-'
  return false
}
