CREATE TABLE IF NOT EXISTS charges (
  id text PRIMARY KEY,
  application_id text NOT NULL UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  amount integer NOT NULL CHECK (amount = 500),
  transaction_id text NOT NULL UNIQUE,
  callback_outcome text NOT NULL CHECK (callback_outcome IN ('success', 'failure')),
  status_outcome text NOT NULL CHECK (status_outcome IN ('success', 'failure')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outbox (
  id text PRIMARY KEY,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS payment_outbox_pending
  ON outbox (available_at, id) WHERE published_at IS NULL;
