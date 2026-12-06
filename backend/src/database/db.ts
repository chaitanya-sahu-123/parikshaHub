import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { DEFAULT_DATABASE_PATH } from '../config/paths.js'

export function createDatabase(filePath?: string): DatabaseSync {
  const resolvedPath = filePath || process.env.DB_PATH || DEFAULT_DATABASE_PATH
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true })

  const db = new DatabaseSync(resolvedPath)
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('candidate', 'admin')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS centres (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      address TEXT NOT NULL,
      accessible INTEGER NOT NULL DEFAULT 0,
      capacity INTEGER NOT NULL DEFAULT 100 CHECK (capacity > 0)
    );
    CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY,
      centre_id TEXT NOT NULL REFERENCES centres(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      capacity INTEGER NOT NULL CHECK (capacity > 0),
      exam_day INTEGER NOT NULL DEFAULT 1 CHECK (exam_day BETWEEN 1 AND 2)
    );
    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      exam TEXT NOT NULL DEFAULT 'Govt Recruitment Exam',
      full_name TEXT NOT NULL,
      date_of_birth TEXT NOT NULL,
      phone TEXT NOT NULL,
      preferred_city TEXT NOT NULL,
      second_preferred_city TEXT,
      third_preferred_city TEXT,
      aadhaar_last_four TEXT,
      accommodation_required INTEGER NOT NULL DEFAULT 0,
      is_disabled INTEGER NOT NULL DEFAULT 0,
      fee_waived INTEGER NOT NULL DEFAULT 0,
      document_verified INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'success', 'failure')),
      payment_callback_status TEXT,
      payment_query_status TEXT,
      transaction_id TEXT,
      roll_number TEXT,
      centre_id TEXT REFERENCES centres(id),
      shift_id TEXT REFERENCES shifts(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('photo', 'supporting_document')),
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_applications_centre_shift ON applications(centre_id, shift_id);
    CREATE INDEX IF NOT EXISTS idx_uploads_application ON uploads(application_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
  `)

  ensureCentreCapacity(db)
  ensureShiftExamDay(db)
  ensureApplicationColumns(db)
  ensureExamWorkflow(db)
  seedDemoCentres(db)
  return db
}

function ensureExamWorkflow(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS answer_keys (
      exam_day INTEGER NOT NULL CHECK (exam_day BETWEEN 1 AND 2),
      shift_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      status TEXT NOT NULL CHECK (status IN ('provisional', 'final')),
      answers_json TEXT NOT NULL,
      dropped_questions_json TEXT NOT NULL DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
      updated_at TEXT NOT NULL,
      finalized_at TEXT,
      PRIMARY KEY (exam_day, shift_name)
    );
    CREATE TABLE IF NOT EXISTS candidate_responses (
      application_id TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
      exam_day INTEGER NOT NULL CHECK (exam_day BETWEEN 1 AND 2),
      shift_name TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS answer_objections (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      exam_day INTEGER NOT NULL CHECK (exam_day BETWEEN 1 AND 2),
      shift_name TEXT NOT NULL,
      question_number INTEGER NOT NULL CHECK (question_number BETWEEN 1 AND 150),
      candidate_answer TEXT,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'upheld', 'rejected')),
      resolution TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      UNIQUE (application_id, exam_day, shift_name, question_number)
    );
    CREATE TABLE IF NOT EXISTS exam_results (
      application_id TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
      exam_day INTEGER NOT NULL CHECK (exam_day BETWEEN 1 AND 2),
      shift_name TEXT NOT NULL,
      raw_score REAL NOT NULL,
      correct_answers INTEGER NOT NULL,
      wrong_answers INTEGER NOT NULL,
      blank_answers INTEGER NOT NULL,
      rank INTEGER NOT NULL CHECK (rank > 0),
      published_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_answer_objections_session
      ON answer_objections(exam_day, shift_name, status);
  `)
  ensureColumn(db, 'answer_keys', 'is_demo', 'INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1))')
  ensureColumn(db, 'candidate_responses', 'is_demo', 'INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1))')
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = new Set(getMany<{ name: string }>(db, `PRAGMA table_info(${table})`).map((item) => item.name))
  if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

function ensureCentreCapacity(db: DatabaseSync): void {
  const columns = new Set(getMany<{ name: string }>(db, 'PRAGMA table_info(centres)').map((column) => column.name))
  if (columns.has('capacity')) return

  db.exec('ALTER TABLE centres ADD COLUMN capacity INTEGER NOT NULL DEFAULT 100 CHECK (capacity > 0)')
  db.exec(`
    UPDATE centres
    SET capacity = COALESCE(
      (SELECT SUM(shifts.capacity) FROM shifts WHERE shifts.centre_id = centres.id),
      100
    )
  `)
}

function ensureShiftExamDay(db: DatabaseSync): void {
  const columns = new Set(getMany<{ name: string }>(db, 'PRAGMA table_info(shifts)').map((column) => column.name))
  if (!columns.has('exam_day')) {
    db.exec('ALTER TABLE shifts ADD COLUMN exam_day INTEGER NOT NULL DEFAULT 1 CHECK (exam_day BETWEEN 1 AND 2)')
  }
}

function ensureApplicationColumns(db: DatabaseSync): void {
  const columns = new Set(getMany<{ name: string }>(db, 'PRAGMA table_info(applications)').map((column) => column.name))
  const additions: Array<[string, string]> = [
    ['second_preferred_city', 'TEXT'],
    ['third_preferred_city', 'TEXT'],
    ['aadhaar_last_four', 'TEXT'],
    ['roll_number', 'TEXT'],
    ['is_disabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['fee_waived', 'INTEGER NOT NULL DEFAULT 0'],
    ['payment_callback_status', 'TEXT'],
    ['payment_query_status', 'TEXT'],
  ]
  for (const [name, type] of additions) {
    if (!columns.has(name)) db.exec(`ALTER TABLE applications ADD COLUMN ${name} ${type}`)
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_applications_roll_number ON applications(roll_number) WHERE roll_number IS NOT NULL')
  backfillRollNumbers(db)
}

function backfillRollNumbers(db: DatabaseSync): void {
  const paidApplications = getMany<{ id: string }>(
    db,
    "SELECT id FROM applications WHERE payment_status = 'success' AND roll_number IS NULL",
  )
  if (!paidApplications.length) return

  db.exec('BEGIN')
  try {
    const update = db.prepare('UPDATE applications SET roll_number = ? WHERE id = ?')
    for (const application of paidApplications) {
      update.run(generateUniqueRollNumber(db), application.id)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function generateUniqueRollNumber(db: DatabaseSync): string {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const rollNumber = String(crypto.randomInt(1_000_000_000, 10_000_000_000))
    const existing = getOne<{ id: string }>(db, 'SELECT id FROM applications WHERE roll_number = ?', rollNumber)
    if (!existing) return rollNumber
  }
  throw new Error('Could not generate a unique roll number.')
}

export function getOne<T extends object>(
  db: DatabaseSync,
  sql: string,
  ...params: SQLInputValue[]
): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined
}

export function getMany<T extends object>(
  db: DatabaseSync,
  sql: string,
  ...params: SQLInputValue[]
): T[] {
  return db.prepare(sql).all(...params) as T[]
}

function seedDemoCentres(db: DatabaseSync): void {
  const insertCentre = db.prepare(
    `INSERT INTO centres (id, name, city, address, accessible, capacity) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       city = excluded.city,
       address = excluded.address,
       accessible = excluded.accessible`,
  )
  const insertShift = db.prepare(
    `INSERT INTO shifts (id, centre_id, name, start_time, end_time, capacity, exam_day)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       start_time = excluded.start_time,
       end_time = excluded.end_time,
       capacity = excluded.capacity,
       exam_day = excluded.exam_day`,
  )
  const cities = [
    {
      id: 'demo-delhi',
      city: 'New Delhi',
      capacity: 100,
      addresses: [
        'IIT Delhi, Hauz Khas, New Delhi, Delhi 110016',
        'C-DAC, Plot 20, FC-33, Jasola Institutional Area, New Delhi, Delhi 110025',
      ],
    },
    {
      id: 'demo-jaipur',
      city: 'Jaipur',
      capacity: 90,
      addresses: [
        'MNIT Jaipur, JLN Marg, Jaipur, Rajasthan 302017',
        'University of Rajasthan, JLN Marg, Jaipur, Rajasthan 302004',
      ],
    },
    {
      id: 'demo-hyderabad',
      city: 'Hyderabad',
      capacity: 110,
      addresses: [
        'IIIT Hyderabad, Gachibowli, Hyderabad, Telangana 500032',
        'University of Hyderabad, Prof. C.R. Rao Road, Gachibowli, Hyderabad, Telangana 500046',
      ],
    },
    {
      id: 'demo-mumbai',
      city: 'Mumbai',
      capacity: 120,
      addresses: [
        'IIT Bombay, Powai, Mumbai, Maharashtra 400076',
        'University of Mumbai, Vidyanagari, Santacruz East, Mumbai, Maharashtra 400098',
      ],
    },
    {
      id: 'demo-bengaluru',
      city: 'Bengaluru',
      capacity: 110,
      addresses: [
        'Indian Institute of Science, CV Raman Road, Bengaluru, Karnataka 560012',
        'C-DAC, Knowledge Park, Old Madras Road, Byappanahalli, Bengaluru, Karnataka 560038',
      ],
    },
    {
      id: 'demo-chennai',
      city: 'Chennai',
      capacity: 100,
      addresses: [
        'IIT Madras, IIT P.O., Chennai, Tamil Nadu 600036',
        'Anna University, Sardar Patel Road, Guindy, Chennai, Tamil Nadu 600025',
      ],
    },
    {
      id: 'demo-kolkata',
      city: 'Kolkata',
      capacity: 105,
      addresses: [
        'Jadavpur University, 188 Raja S.C. Mallick Road, Kolkata, West Bengal 700032',
        'University of Calcutta, 87/1 College Street, Kolkata, West Bengal 700073',
      ],
    },
    {
      id: 'demo-pune',
      city: 'Pune',
      capacity: 100,
      addresses: [
        'Pune University, Pune, Maharashtra 411007',
        'COEP Technological University, Wellesley Road, Shivajinagar, Pune, Maharashtra 411005',
      ],
    },
    {
      id: 'demo-lucknow',
      city: 'Lucknow',
      capacity: 90,
      addresses: [
        'IIM Lucknow, Prabandh Nagar, IIM Road, Lucknow, Uttar Pradesh 226013',
        'University of Lucknow, University Road, Lucknow, Uttar Pradesh 226007',
      ],
    },
    {
      id: 'demo-ahmedabad',
      city: 'Ahmedabad',
      capacity: 100,
      addresses: [
        'Nirma University, S.G. Highway, Ahmedabad, Gujarat 382481',
        'Gujarat University, Navrangpura, Ahmedabad, Gujarat 380009',
      ],
    },
    {
      id: 'demo-bhopal',
      city: 'Bhopal',
      capacity: 85,
      addresses: [
        'MANIT Bhopal, Link Road Number 3, Bhopal, Madhya Pradesh 462003',
        'Barkatullah University, Hoshangabad Road, Bhopal, Madhya Pradesh 462026',
      ],
    },
    {
      id: 'demo-patna',
      city: 'Patna',
      capacity: 90,
      addresses: [
        'NIT Patna, Ashok Rajpath, Mahendru, Patna, Bihar 800005',
        'Patna University, Ashok Rajpath, Patna, Bihar 800005',
      ],
    },
    {
      id: 'demo-chandigarh',
      city: 'Chandigarh',
      capacity: 95,
      addresses: [
        'Panjab University, Sector 14, Chandigarh 160014',
        'PEC University of Technology, Sector 12, Chandigarh 160012',
      ],
    },
    {
      id: 'demo-guwahati',
      city: 'Guwahati',
      capacity: 80,
      addresses: [
        'IIT Guwahati, Guwahati, Assam 781039',
        'Guwahati University, Jalukbari, Guwahati, Assam 781014',
      ],
    },
    {
      id: 'demo-bhubaneswar',
      city: 'Bhubaneswar',
      capacity: 85,
      addresses: [
        'IIT Bhubaneswar, Argul, Jatni, Khordha, Odisha 752050',
        'Utkal University, Vani Vihar, Bhubaneswar, Odisha 751004',
      ],
    },
  ]
  const demoCentres = cities.flatMap((centre) => centre.addresses.map((address, index) => ({
    id: index === 0 ? centre.id : `${centre.id}-${index + 1}`,
    name: `${centre.city} Computer-Based Test Centre - Digital Zone ${index + 1}`,
    city: centre.city,
    capacity: centre.capacity,
    address: `${address}`,
    accessible: 1,
  })))

  db.exec('BEGIN')
  try {
    const shifts = [
      { key: 'morning', day: 1, name: 'Shift 1', start: '09:00', end: '12:00' },
      { key: 'afternoon', day: 1, name: 'Shift 2', start: '13:00', end: '16:00' },
      { key: 'day1-evening', day: 1, name: 'Shift 3', start: '17:00', end: '20:00' },
      { key: 'day2-morning', day: 2, name: 'Shift 1', start: '09:00', end: '12:00' },
      { key: 'day2-afternoon', day: 2, name: 'Shift 2', start: '13:00', end: '16:00' },
      { key: 'day2-evening', day: 2, name: 'Shift 3', start: '17:00', end: '20:00' },
    ]

    for (const centre of demoCentres) {
      const existing = getOne<{ capacity: number }>(db, 'SELECT capacity FROM centres WHERE id = ?', centre.id)
      const capacity = existing?.capacity ?? centre.capacity
      insertCentre.run(centre.id, centre.name, centre.city, centre.address, centre.accessible, capacity)
      const currentPeakBookings = Number(getOne<{ count: number | bigint }>(db, `
        SELECT COALESCE(MAX(booked), 0) AS count FROM (
          SELECT COUNT(*) AS booked FROM applications
          WHERE centre_id = ? GROUP BY shift_id
        )
      `, centre.id)?.count ?? 0)
      const shiftCapacity = Math.max(Math.ceil(capacity / shifts.length), currentPeakBookings)
      for (const shift of shifts) {
        insertShift.run(
          `${centre.id}-${shift.key}`,
          centre.id,
          shift.name,
          shift.start,
          shift.end,
          shiftCapacity,
          shift.day,
        )
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
