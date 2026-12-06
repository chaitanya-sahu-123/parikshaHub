CREATE TABLE IF NOT EXISTS candidates (
  id text PRIMARY KEY,
  candidate_name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  date_of_birth date NOT NULL,
  photo_object_key text,
  districts text[] NOT NULL,
  accessibility_required boolean NOT NULL DEFAULT false,
  submitted_at timestamptz NOT NULL,
  payment_status text NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'success', 'failure')),
  fee_waived boolean NOT NULL DEFAULT false,
  fee_amount integer NOT NULL CHECK (fee_amount IN (0, 500)),
  roll_number text UNIQUE
);
CREATE TABLE IF NOT EXISTS centres (
  id text PRIMARY KEY,
  district text NOT NULL,
  name text NOT NULL,
  accessible boolean NOT NULL DEFAULT false,
  capacity integer NOT NULL CHECK (capacity BETWEEN 200 AND 1200)
);
CREATE TABLE IF NOT EXISTS shifts (
  id text PRIMARY KEY,
  centre_id text NOT NULL REFERENCES centres(id),
  exam_day integer NOT NULL CHECK (exam_day BETWEEN 1 AND 2),
  shift_number integer NOT NULL CHECK (shift_number BETWEEN 1 AND 3),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  UNIQUE (centre_id, exam_day, shift_number)
);
CREATE TABLE IF NOT EXISTS allocations (
  candidate_id text PRIMARY KEY REFERENCES candidates(id),
  centre_id text NOT NULL REFERENCES centres(id),
  shift_id text NOT NULL REFERENCES shifts(id),
  allocated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (candidate_id, shift_id)
);
CREATE INDEX IF NOT EXISTS allocations_shift_count ON allocations (shift_id);
CREATE TABLE IF NOT EXISTS allocation_runs (
  id text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  allocated_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  error text
);
CREATE TABLE IF NOT EXISTS admit_card_jobs (
  candidate_id text PRIMARY KEY REFERENCES candidates(id),
  priority integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admit_cards (
  id text PRIMARY KEY,
  candidate_id text NOT NULL REFERENCES candidates(id),
  card_version integer NOT NULL,
  object_key text NOT NULL UNIQUE,
  qr_token text NOT NULL UNIQUE,
  valid boolean NOT NULL DEFAULT true,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (candidate_id, card_version)
);
CREATE TABLE IF NOT EXISTS scan_batches (
  batch_id text PRIMARY KEY,
  expected_chunks integer NOT NULL CHECK (expected_chunks > 0),
  expected_sheets integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'queued', 'processing', 'completed', 'failed')),
  error text,
  completed_at timestamptz
);
CREATE TABLE IF NOT EXISTS scan_chunks (
  batch_id text NOT NULL REFERENCES scan_batches(batch_id),
  chunk_number integer NOT NULL CHECK (chunk_number >= 0),
  checksum text NOT NULL,
  object_key text NOT NULL,
  PRIMARY KEY (batch_id, chunk_number)
);
CREATE TABLE IF NOT EXISTS answer_sheets (
  id text PRIMARY KEY,
  batch_id text REFERENCES scan_batches(batch_id),
  candidate_id text NOT NULL REFERENCES candidates(id),
  shift_id text NOT NULL REFERENCES shifts(id),
  checksum text NOT NULL UNIQUE,
  object_key text NOT NULL,
  answers jsonb NOT NULL,
  attendance_status text NOT NULL DEFAULT 'present'
    CHECK (attendance_status IN ('present', 'absent', 'unknown')),
  review_required boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS answer_sheets_shift ON answer_sheets (shift_id);
CREATE TABLE IF NOT EXISTS sheet_review_queue (
  id text PRIMARY KEY,
  batch_id text,
  candidate_id text,
  reason text NOT NULL,
  payload jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS answer_keys (
  shift_id text NOT NULL REFERENCES shifts(id),
  version integer NOT NULL,
  answers jsonb NOT NULL,
  dropped_questions integer[] NOT NULL DEFAULT '{}',
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shift_id, version)
);
CREATE TABLE IF NOT EXISTS scoring_runs (
  id text PRIMARY KEY,
  shift_id text NOT NULL REFERENCES shifts(id),
  key_version integer NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  error text
);
CREATE TABLE IF NOT EXISTS normalization_versions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shift_statistics jsonb NOT NULL,
  overall_mean numeric NOT NULL,
  overall_standard_deviation numeric NOT NULL CHECK (overall_standard_deviation > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS scores (
  sheet_id text NOT NULL REFERENCES answer_sheets(id),
  key_version integer NOT NULL,
  normalization_version integer NOT NULL REFERENCES normalization_versions(id),
  raw_score numeric NOT NULL,
  normalized_score numeric NOT NULL,
  wrong_answers integer NOT NULL,
  scored_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sheet_id, key_version, normalization_version)
);
CREATE TABLE IF NOT EXISTS outbox (
  id text PRIMARY KEY,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS exam_outbox_pending ON outbox (created_at) WHERE published_at IS NULL;
CREATE TABLE IF NOT EXISTS processed_events (
  event_id text PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);
