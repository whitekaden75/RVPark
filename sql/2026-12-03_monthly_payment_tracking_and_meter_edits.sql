-- Run after the existing monthly office payments and meter usage migrations.
-- Creates tracking/audit tables only; does not record payments or change readings.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS monthly_payment_status (
  reservation_id bigint NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  billing_month date NOT NULL CHECK (EXTRACT(DAY FROM billing_month) = 1),
  paid boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by_admin_user_id bigint REFERENCES admin_users(id) ON DELETE SET NULL,
  PRIMARY KEY (reservation_id, billing_month)
);
CREATE TABLE IF NOT EXISTS monthly_payment_status_history (
  id bigserial PRIMARY KEY,
  reservation_id bigint NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  billing_month date NOT NULL,
  paid boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  admin_user_id bigint REFERENCES admin_users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS monthly_meter_edit_history (
  id bigserial PRIMARY KEY,
  reservation_id bigint NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  meter_reading_id bigint NOT NULL REFERENCES monthly_meter_readings(id),
  before_readings jsonb NOT NULL,
  after_readings jsonb NOT NULL,
  affected_months jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  admin_user_id bigint REFERENCES admin_users(id) ON DELETE SET NULL
);
COMMIT;
