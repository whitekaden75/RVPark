-- Run once in the existing Railway PostgreSQL database before deploying the
-- "Match statements" and "Tax package" bookkeeping screens.
-- Adds columns only. Existing documents, transactions and matches are unchanged.
-- Safe to run more than once.
BEGIN;

-- Why an entry has no receipt/statement partner (bank fee, lost receipt, paid in cash...).
ALTER TABLE bookkeeping_transactions ADD COLUMN IF NOT EXISTS receipt_exception text;

-- Whether a statement line moved money into or out of the account. Used to check
-- that every line was read from a statement. NULL for entries read before this change.
ALTER TABLE bookkeeping_transactions ADD COLUMN IF NOT EXISTS money_direction text;
ALTER TABLE bookkeeping_transactions DROP CONSTRAINT IF EXISTS bookkeeping_transactions_money_direction_check;
ALTER TABLE bookkeeping_transactions ADD CONSTRAINT bookkeeping_transactions_money_direction_check
  CHECK (money_direction IS NULL OR money_direction IN ('in', 'out'));

-- "Keep both" on a possible duplicate, so it is not flagged again.
ALTER TABLE bookkeeping_transactions ADD COLUMN IF NOT EXISTS duplicate_reviewed boolean NOT NULL DEFAULT false;

-- What "Check with AI" suggested for a statement line, and which receipts it has
-- already looked at. A suggestion never changes the books until someone confirms it.
ALTER TABLE bookkeeping_transactions ADD COLUMN IF NOT EXISTS ai_match jsonb;

-- What both entries looked like before a match, so Undo restores them exactly.
ALTER TABLE bookkeeping_consolidations ADD COLUMN IF NOT EXISTS previous_values jsonb;

COMMIT;
