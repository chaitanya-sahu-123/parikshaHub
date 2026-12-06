CREATE TABLE IF NOT EXISTS applications (
  id text PRIMARY KEY,
  candidate_name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  date_of_birth date NOT NULL,
  photo_object_key text,
  districts text[] NOT NULL CHECK (cardinality(districts) = 3),
  accessibility_required boolean NOT NULL DEFAULT false,
  fee_waived boolean NOT NULL DEFAULT false,
  fee_amount integer NOT NULL CHECK (fee_amount IN (0, 500)),
  payment_status text NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'success', 'failure')),
  payment_callback text CHECK (payment_callback IN ('success', 'failure')),
  payment_status_query text CHECK (payment_status_query IN ('success', 'failure')),
  payment_transaction_id text,
  roll_number text UNIQUE,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS applications_allocation_order
  ON applications (submitted_at, id) WHERE payment_status = 'success';
CREATE TABLE IF NOT EXISTS payment_confirmations (
  event_id text PRIMARY KEY,
  transaction_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('callback', 'status_query')),
  outcome text NOT NULL CHECK (outcome IN ('success', 'failure')),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, source)
);
CREATE TABLE IF NOT EXISTS outbox (
  id text PRIMARY KEY,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox (created_at) WHERE published_at IS NULL;
