-- Run before deploying bank-fee support. Safe to rerun.
-- Fee quotes use the configured actual Stripe ACH rate/cap. Office cash/check
-- payments have no processing fee. Existing payment records remain unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE stripe_payment_records
  ADD COLUMN IF NOT EXISTS bank_processing_fee_cents integer NOT NULL DEFAULT 0
    CHECK (bank_processing_fee_cents >= 0 AND (bank_processing_fee_cents=0 OR bank_processing_fee_cents < amount_cents)),
  ADD COLUMN IF NOT EXISTS bank_processing_fee_policy jsonb,
  ADD COLUMN IF NOT EXISTS bank_processing_fee_accepted_at timestamptz;
COMMIT;

-- Fee audit: retain these records and the Stripe processing-fee statements.
-- amount_cents is the gross debit; rent/utilities credit excludes the fee.
SELECT id,reservation_id,stripe_checkout_session_id,stripe_payment_intent_id,
  amount_cents AS gross_debit_cents,
  amount_cents-bank_processing_fee_cents AS reservation_credit_cents,
  bank_processing_fee_cents,bank_processing_fee_policy,
  bank_processing_fee_accepted_at,payment_status
FROM stripe_payment_records WHERE bank_processing_fee_cents>0
ORDER BY id DESC;
