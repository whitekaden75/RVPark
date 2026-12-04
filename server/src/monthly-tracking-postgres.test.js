import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { registerMonthlyPaymentTrackerRoutes } from './monthly-payment-tracker.js';
import { registerMonthlyMeterEditRoutes } from './monthly-meter-edits.js';
import { registerMonthlyOfficePaymentRoutes } from './monthly-office-payments.js';

const databaseUrl = process.env.RVPARK_TEST_DATABASE_URL;
if (databaseUrl && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname)) throw new Error('Use a disposable local database.');

test('PostgreSQL saves monthly paid marks and receipt totals, and atomically corrects historical meter intervals', { skip: !databaseUrl }, async () => {
  const schema = `monthly_tracking_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public` });
  const handlers = new Map(), notifications = [];
  const app = Object.fromEntries(['get', 'post', 'put'].map(method => [method, (path, fn) => handlers.set(`${method} ${path}`, fn)]));
  const getReservation = async (queryable, id) => {
    const row = (await queryable.query('SELECT * FROM reservations WHERE id=$1', [id])).rows[0];
    return row ? { ...row, amountPaid: Number(row.amount_paid), siteStays: [] } : null;
  };
  const deps = { pool, getReservation, notify: event => notifications.push(event), now: () => new Date('2026-12-03T20:00:00Z') };
  registerMonthlyPaymentTrackerRoutes(app, deps);
  registerMonthlyMeterEditRoutes(app, deps);
  registerMonthlyOfficePaymentRoutes(app, deps);
  const paidPath = 'put /api/reservations/:id/monthly-payment-status/:month';
  const previewPath = 'post /api/reservations/:id/monthly-meter-readings/:readingId/preview';
  const savePath = 'put /api/reservations/:id/monthly-meter-readings/:readingId';
  async function call(path, body = {}, overrides = {}) {
    const res = { code: 200, setHeader() {}, status(value) { this.code = value; return this; }, json(body) { this.body = body; return this; } };
    await handlers.get(path)({ params: { id: '42', month: '2026-11', readingId: '2', ...overrides }, query: { year: '2026' }, body, adminUser: { id: 7 } }, res);
    return res;
  }
  const count = async table => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
  try {
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE admin_users(id bigint PRIMARY KEY);
      CREATE TABLE reservations(id bigint PRIMARY KEY,status text DEFAULT 'active',billing_mode text DEFAULT 'monthly',
        reservation_term text DEFAULT 'standard',amount_paid numeric DEFAULT 0,electric_meter_reading numeric,merged_into_reservation_id bigint);
      CREATE TABLE reservation_payment_events(id bigserial PRIMARY KEY,reservation_id bigint REFERENCES reservations(id),stripe_payment_record_id bigint,
        amount numeric, payment_source text,note text,recorded_at timestamptz DEFAULT now(),created_at timestamptz DEFAULT now());
      CREATE TABLE monthly_meter_readings(id bigserial PRIMARY KEY,reservation_id bigint REFERENCES reservations(id),reading numeric,reading_date date,note text,
        previous_reading numeric,usage_kwh numeric CHECK(usage_kwh>=0),electric_charge numeric,created_at timestamptz DEFAULT now());
      CREATE VIEW monthly_meter_reading_details AS SELECT * FROM monthly_meter_readings;
      INSERT INTO admin_users VALUES(7);
      INSERT INTO reservations(id,electric_meter_reading) VALUES(42,3000),(99,700);
      INSERT INTO reservations(id,billing_mode) VALUES(100,'standard');
      INSERT INTO reservations(id,merged_into_reservation_id) VALUES(101,42);
      INSERT INTO monthly_meter_readings(reservation_id,reading,reading_date,note,previous_reading,usage_kwh,electric_charge) VALUES
        (42,1000,'2026-09-30','',NULL,NULL,NULL),(42,2000,'2026-10-31','',1000,1000,95),(42,3000,'2026-11-30','',2000,1000,170),
        (99,700,'2026-11-30','',NULL,NULL,NULL);`);
    const officeSql = await readFile(new URL('../../sql/2026-11-01_monthly_office_payments.sql', import.meta.url), 'utf8');
    const setup = await readFile(new URL('../../sql/2026-12-03_monthly_payment_tracking_and_meter_edits.sql', import.meta.url), 'utf8');
    await pool.query(officeSql); await pool.query(setup); await pool.query(setup);
    const receipt = { amount: '350.25', tenderType: 'check', checkNumber: '0012', paymentDate: '2026-10-31', paymentMonth: '2026-11', note: 'Partial rent', requestId: randomUUID() };
    assert.equal((await call('post /api/reservations/:id/monthly-office-payments', receipt)).code, 201);
    assert.equal((await call('post /api/reservations/:id/monthly-office-payments', receipt)).body.duplicate, true);
    await pool.query("INSERT INTO reservation_payment_events(reservation_id,amount,payment_source,recorded_at) VALUES(42,123,'stripe','2026-11-01')");
    const initial = await call('get /api/monthly/payment-tracker');
    assert.equal(initial.code, 200);
    assert.deepEqual(initial.body.statuses, []);
    assert.deepEqual(initial.body.payments, [{ reservationId: '42', paymentMonth: '2026-11', amount: 350.25, paymentCount: 1 }]);
    const marked = await call(paidPath, { paid: true, expectedUpdatedAt: null });
    assert.equal(marked.code, 200, marked.body.message);
    assert.equal(marked.body.paid, true);
    assert.equal((await call(paidPath, { paid: false, expectedUpdatedAt: null })).code, 409);
    const opened = await call(paidPath, { paid: false, expectedUpdatedAt: marked.body.updatedAt });
    assert.equal(opened.code, 200); assert.equal(opened.body.paid, false);
    assert.equal((await call(paidPath, { paid: true, expectedUpdatedAt: null }, { month: '2026-12' })).code, 200);
    assert.equal((await call(paidPath, { paid: true, expectedUpdatedAt: null }, { month: '2026-13' })).code, 400);
    assert.equal((await call(paidPath, { paid: true, expectedUpdatedAt: null }, { id: '100' })).code, 409);
    assert.equal((await call(paidPath, { paid: true, expectedUpdatedAt: null }, { id: '101' })).code, 409);
    assert.equal(await count('monthly_payment_status_history'), 3);
    assert.equal(Number((await pool.query('SELECT amount_paid FROM reservations WHERE id=42')).rows[0].amount_paid), 350.25);
    assert.equal(await count('reservation_payment_events'), 2);

    const edit = { reading: '2100', readingDate: '2026-10-31', note: 'Corrected typo' };
    const preview = await call(previewPath, edit);
    assert.equal(preview.code, 200, preview.body.message);
    assert.equal(preview.body.changes.length, 2);
    assert.equal(await count('monthly_meter_edit_history'), 0);
    assert.equal(Number((await pool.query('SELECT reading FROM monthly_meter_readings WHERE id=2')).rows[0].reading), 2000);
    assert.equal((await call(savePath, { ...edit, reading: 2200, previewToken: preview.body.token })).code, 409);
    const saved = await call(savePath, { ...edit, previewToken: preview.body.token });
    assert.equal(saved.code, 200, saved.body.message);
    assert.equal(saved.body.readings[0].previous_reading, 2100);
    assert.equal(saved.body.readings[0].usage_kwh, 900);
    assert.equal(saved.body.readings[0].electric_charge, 153);
    assert.equal(saved.body.readings[1].electric_charge, 112);
    assert.equal(Number((await pool.query('SELECT electric_meter_reading FROM reservations WHERE id=42')).rows[0].electric_meter_reading), 3000);
    assert.equal(await count('monthly_meter_edit_history'), 1);
    assert.equal((await call(savePath, { ...edit, previewToken: preview.body.token })).code, 409);
    assert.equal((await call(previewPath, edit, { readingId: '4' })).code, 404);
    assert.equal((await call(previewPath, edit, { id: '100' })).code, 409);
    assert.equal((await call(previewPath, edit, { id: '101' })).code, 409);
    const lastEdit = { reading: 3100, readingDate: '2026-11-30', note: '' };
    const lastPreview = await call(previewPath, lastEdit, { readingId: '3' });
    assert.equal((await call(savePath, { ...lastEdit, previewToken: lastPreview.body.token }, { readingId: '3' })).code, 200);
    assert.equal(Number((await pool.query('SELECT electric_meter_reading FROM reservations WHERE id=42')).rows[0].electric_meter_reading), 3100);
    const stale = await call(previewPath, edit);
    await pool.query("UPDATE monthly_meter_readings SET note='Another staff edit' WHERE id=3");
    assert.equal((await call(savePath, { ...edit, previewToken: stale.body.token })).code, 409);
    const rollbackEdit = { ...edit, reading: 2200 };
    const rollbackPreview = await call(previewPath, rollbackEdit);
    await pool.query('DROP TABLE monthly_meter_edit_history');
    assert.equal((await call(savePath, { ...rollbackEdit, previewToken: rollbackPreview.body.token })).code, 503);
    assert.equal(Number((await pool.query('SELECT reading FROM monthly_meter_readings WHERE id=2')).rows[0].reading), 2100);
    assert.equal(Number((await pool.query('SELECT previous_reading FROM monthly_meter_readings WHERE id=3')).rows[0].previous_reading), 2100);
    assert.equal(await count('reservation_payment_events'), 2);
    assert.equal((await pool.query('SELECT reading FROM monthly_meter_readings WHERE reservation_id=99')).rows[0].reading, '700');
    assert.equal(notifications.filter(event => event.reason === 'monthly_meter_edited').length, 2);
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
