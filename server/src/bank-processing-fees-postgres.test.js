import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import pg from 'pg';
import { paymentCreditAmounts } from './bank-processing-fees.js';
import { serializeMonthlyPayment } from './monthly-office-payments.js';

const databaseUrl = process.env.RVPARK_TEST_DATABASE_URL;
if (databaseUrl && !['localhost','127.0.0.1','[::1]'].includes(new URL(databaseUrl).hostname)) throw new Error('Use a disposable local database.');

test('bank fee migration and settlement retain the fee audit without inflating or duplicating rent receipts', { skip: !databaseUrl }, async () => {
  const schema = `bank_fee_${randomUUID().replaceAll('-', '')}`;
  const db = new pg.Client({ connectionString: databaseUrl, options: `-c search_path=${schema},public` });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema};
      CREATE TABLE reservations(id bigint PRIMARY KEY,status text,payment_method text,amount_paid numeric DEFAULT 0);
      CREATE TABLE stripe_payment_records(id bigint PRIMARY KEY,reservation_id bigint REFERENCES reservations(id),amount_cents integer,
        currency text,payment_status text,activate_reservation_on_payment boolean DEFAULT false,stripe_checkout_session_id text,
        stripe_payment_intent_id text,stripe_charge_id text,checkout_status text,stripe_customer_email text,stripe_payment_method_type text,
        amount_received_cents integer,paid_at timestamptz,failed_at timestamptz,expired_at timestamptz,last_error_message text,
        last_event_id text,last_event_type text,last_event_created_at timestamptz);
      CREATE TABLE reservation_payment_events(id bigserial PRIMARY KEY,reservation_id bigint,stripe_payment_record_id bigint UNIQUE,
        amount numeric,payment_source text,note text,recorded_at timestamptz);
      INSERT INTO reservations VALUES(42,'active','bank',0);
      INSERT INTO stripe_payment_records(id,reservation_id,amount_cents,payment_status) VALUES(1,42,10000,'unpaid');`);
    const migration = await readFile(new URL('../../sql/2026-11-30_monthly_bank_processing_fees.sql', import.meta.url), 'utf8');
    await db.query(migration); await db.query(migration);
    assert.equal((await db.query('SELECT bank_processing_fee_cents FROM stripe_payment_records WHERE id=1')).rows[0].bank_processing_fee_cents, 0);
    await db.query(`INSERT INTO stripe_payment_records
      (id,reservation_id,amount_cents,payment_status,bank_processing_fee_cents,bank_processing_fee_policy,bank_processing_fee_accepted_at)
      VALUES(2,42,12500,'processing',100,'{"version":"ach-processing-v1","basisPoints":80,"capCents":500}',now())`);
    const source = await readFile(new URL('./index.js', import.meta.url), 'utf8');
    const declarations = ['insertReservationPaymentEvent','redirectMergedPaymentRecord','applyStripePaymentSettlement'].map(name => {
      const start = source.indexOf(`async function ${name}(`);
      return source.slice(start, source.indexOf('\n}\n', start) + 3);
    });
    const settle = vm.runInNewContext(`${declarations.join('\n')}\napplyStripePaymentSettlement`, {
      paymentCreditAmounts, toPriceNumber: value => value == null ? null : Number(value)
    });
    for (let i = 0; i < 3; i++) {
      await db.query('BEGIN');
      const record = (await db.query('SELECT * FROM stripe_payment_records WHERE id=2 FOR UPDATE')).rows[0];
      await settle(db, record, { paymentStatus: 'paid', paymentMethodType: 'us_bank_account', amountReceivedCents: 12500,
        paymentIntentId: 'pi_fee', paidAt: '2026-11-30T20:00:00Z' });
      await db.query('COMMIT');
    }
    assert.equal(Number((await db.query('SELECT amount_paid FROM reservations WHERE id=42')).rows[0].amount_paid), 124);
    const events = (await db.query('SELECT * FROM reservation_payment_events')).rows;
    assert.equal(events.length, 1); assert.equal(Number(events[0].amount), 124);
    const receipt = serializeMonthlyPayment(events[0]);
    assert.equal(receipt.processingFee, 1); assert.equal(receipt.totalAmount, 125);
    const stored = (await db.query('SELECT * FROM stripe_payment_records WHERE id=2')).rows[0];
    assert.equal(stored.amount_received_cents, 12500); assert.equal(stored.bank_processing_fee_cents, 100);
    assert.ok(stored.bank_processing_fee_accepted_at); assert.equal(stored.bank_processing_fee_policy.basisPoints, 80);
    await assert.rejects(() => db.query('UPDATE stripe_payment_records SET bank_processing_fee_cents=12500 WHERE id=2'), /check constraint/);
  } finally {
    await db.query('ROLLBACK');
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.end();
  }
});
