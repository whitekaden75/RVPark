-- Run before deploying the failed-text alerts and monthly texting update.
-- This only creates the list of failed texts shown to staff. It does not send
-- messages or change bookings, payments, meter readings or existing texts.
-- Safe to run more than once.
BEGIN;
CREATE TABLE IF NOT EXISTS text_failure_alerts (
  id bigserial PRIMARY KEY,
  message_sid text UNIQUE,
  to_number text NOT NULL,
  body text NOT NULL DEFAULT '',
  state text NOT NULL CHECK (state IN ('failed', 'undelivered', 'uncertain')),
  error_code text,
  error_message text,
  failed_at timestamptz NOT NULL DEFAULT now(),
  dismissed_at timestamptz,
  dismissed_by text
);
CREATE INDEX IF NOT EXISTS text_failure_alerts_open_idx
  ON text_failure_alerts (failed_at DESC) WHERE dismissed_at IS NULL;
COMMIT;
