import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createMessaging } from './messaging.js';
import { createTextFailures, isTextRejected, registerTextFailureRoutes, textFailureReason } from './text-failures.js';

const databaseUrl = process.env.RVPARK_TEST_DATABASE_URL;
if (databaseUrl && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname)) throw Error('Use a disposable local database.');
const rejected = (code = 21211) => Object.assign(new Error('Provider wording'), { status: 400, code });
const footer = '\n\nReply STOP to unsubscribe or HELP for assistance.';

test('only an explicit rejection counts as not sent', () => {
  assert.equal(isTextRejected({ status: 400 }), true); assert.equal(isTextRejected({ status: 429 }), true);
  for (const status of [undefined, 408, 500, 503]) assert.equal(isTextRejected({ status }), false);
  assert.match(textFailureReason('21610'), /STOP/); assert.equal(textFailureReason(null, 'Provider wording'), 'Provider wording');
  assert.match(textFailureReason('99999'), /99999/);
});

test('alert problems never change the result of a text, and a missing migration is explained', async () => {
  const logs = [];
  const failures = createTextFailures({ pool: { query: async () => { throw Object.assign(new Error('missing'), { code: '42P01' }); } },
    logger: { error: (...args) => logs.push(args.join(' ')) } });
  await failures.recordSendFailure({ to: '5415550101', body: 'Hi', error: rejected() });
  await failures.recordDeliveryFailure({ sid: 'SM1', to_number: '+15415550101', status: 'failed' });
  await failures.resolve({ to: '5415550101', body: 'Hi', sid: 'SM1' });
  assert.equal(logs.length, 3); assert.match(logs[0], /2026-12-31_text_failure_alerts/);
  const routes = {};
  registerTextFailureRoutes({ get: (path, fn) => { routes[path] = fn; }, post: (path, fn) => { routes[path] = fn; } }, failures);
  const call = async (path, body) => {
    const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
    await routes[path]({ body }, res); return res;
  };
  const list = await call('/api/messages/failures');
  assert.equal(list.code, 503); assert.equal(list.body.setup, true); assert.match(list.body.message, /Run sql/);
  for (const ids of [undefined, [], ['1; DROP'], [null]]) assert.equal((await call('/api/messages/failures/dismiss', { ids })).code, 400);
});

test('delivery failures alert only for outgoing texts that failed', async () => {
  const alerts = [];
  let row;
  const messaging = createMessaging({ pool: { query: async () => ({ rows: [row] }) }, notify() {}, onDeliveryFailure: async message => alerts.push(message.sid) });
  for (const [sid, direction, status] of [['A', 'outbound-api', 'delivered'], ['B', 'outbound-api', 'undelivered'], ['C', 'outbound-api', 'failed'], ['D', 'inbound', 'failed']]) {
    row = { sid, direction, status }; await messaging.save(row);
  }
  assert.deepEqual(alerts, ['B', 'C']);
});

test('failed texts are saved once, survive early callbacks, and stay dismissed', { skip: !databaseUrl }, async () => {
  const schema = `text_failures_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public` });
  try {
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE customers(id bigint PRIMARY KEY,first_name text,last_name text,phone_number text);
      CREATE TABLE text_messages(sid text PRIMARY KEY,direction text,from_number text,to_number text,body text,status text,
        error_code text,media_count integer,message_at timestamptz,updated_at timestamptz DEFAULT now());
      INSERT INTO customers VALUES(1,'Jodi','Sample','(541) 555-0101'),(2,'Rob','Sample','5415550101'),(3,'No','Phone',''),(4,'Dan','White','5415550102');`);
    const migration = await readFile(new URL('../../sql/2026-12-31_text_failure_alerts.sql', import.meta.url), 'utf8');
    await pool.query(migration); await pool.query(migration);
    const errors = [];
    const failures = createTextFailures({ pool, logger: { error: (...args) => errors.push(args) } });
    const messaging = createMessaging({ pool, notify() {}, onDeliveryFailure: failures.recordDeliveryFailure });

    await failures.recordSendFailure({ to: '5415550101', body: `Rent${footer}`, error: rejected() });
    await failures.recordSendFailure({ to: '5415550101', body: `Rent${footer}`, error: rejected(21610) });
    let { alerts } = await failures.list();
    assert.equal(alerts.length, 1, 'a repeated failure updates the same alert');
    assert.equal(alerts[0].name, 'Rob Sample / Jodi Sample'); assert.equal(alerts[0].phone, '+15415550101');
    assert.equal(alerts[0].body, 'Rent'); assert.match(alerts[0].reason, /STOP/); assert.equal(alerts[0].state, 'failed');
    await failures.resolve({ to: '5415550101', body: `Rent${footer}`, sid: 'SM0' });
    assert.equal((await failures.list()).alerts.length, 0, 'a successful resend clears it');

    await failures.recordSendFailure({ to: '5415550102', body: 'Maybe', error: new TypeError('fetch failed') });
    ({ alerts } = await failures.list());
    assert.equal(alerts[0].state, 'uncertain'); await failures.dismiss([alerts[0].id], 'tester');

    // The failed status arrives before the send response supplies the text.
    const callback = { sid: 'SM1', to: '+15415550102', status: 'undelivered', error_code: '30003' };
    await messaging.save(callback);
    await messaging.save({ sid: 'SM1', to: '+15415550102', body: `Statement${footer}`, status: 'queued' });
    await failures.resolve({ to: '+15415550102', body: `Statement${footer}`, sid: 'SM1' });
    ({ alerts } = await failures.list());
    assert.equal(alerts.length, 1); assert.equal(alerts[0].name, 'Dan White'); assert.equal(alerts[0].body, 'Statement');
    assert.equal(alerts[0].state, 'undelivered'); assert.match(alerts[0].reason, /turned off/);
    await failures.dismiss([alerts[0].id], 'tester');
    await messaging.save(callback);
    assert.equal((await failures.list()).alerts.length, 0, 'a repeated status does not bring it back');

    await messaging.save({ sid: 'SM2', to: '+15415550102', body: 'Old', status: 'failed', date_sent: '2026-01-01T00:00:00Z' });
    assert.equal((await failures.list()).alerts.length, 0, 'syncing old history does not raise alerts');
    await failures.recordSendFailure({ to: '', body: 'Nobody', error: rejected() });
    assert.equal((await failures.list()).alerts[0].name, '', 'guests without a phone are never matched');
    assert.deepEqual(errors, []);
  } finally { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await pool.end(); }
});
