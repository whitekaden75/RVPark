import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { findPriorMonthlyText, loadElectricityCorrections, registerElectricityCorrectionRoutes } from './monthly-electricity-corrections.js';

test('prior text must carry a verified statement link for this booking and period', () => {
  const messages = [
    { body: 'November 2026 https://park/?pay=forged' },
    { body: 'November 2026 https://park/?pay=other' },
    { sid: 'original', body: 'Electricity for November 2026: $200.94 https://park/?pay=correct' },
  ];
  const readToken = token => token === 'correct' ? { reservationId: 244, description: 'Rent for December 2026 and electricity for November 2026' }
    : token === 'other' ? { reservationId: 295, description: 'Rent for December 2026' } : null;
  assert.equal(findPriorMonthlyText(messages, 244, readToken).message.sid, 'original');
  assert.equal(findPriorMonthlyText(messages, 999, readToken), null);
});

test('missing correction migration gives an actionable error without sending', async () => {
  let handler;
  registerElectricityCorrectionRoutes({ get: (_path, fn) => { handler = fn; } }, {
    pool: { query: async () => { throw Object.assign(Error(), { code: '42P01' }); } }, readToken: () => null,
  });
  const res = { code: 200, setHeader() {}, status(value) { this.code = value; return this; }, json(body) { this.body = body; } };
  await handler({}, res);
  assert.equal(res.code, 503); assert.match(res.body.message, /october_31_meter_corrections.sql/);
});

const databaseUrl = process.env.RVPARK_TEST_DATABASE_URL;
if (databaseUrl && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname)) throw Error('Use a disposable local database.');

test('October 31 import repairs usage, preserves existing baselines and limits corrected drafts', { skip: !databaseUrl }, async () => {
  const schema = `electric_corrections_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public` });
  try {
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE customers(id bigint PRIMARY KEY,first_name text,last_name text,phone_number text);
      CREATE TABLE reservations(id bigint PRIMARY KEY,customer_id bigint,status text DEFAULT 'active',billing_mode text DEFAULT 'monthly',
        reservation_term text DEFAULT 'yearly',monthly_rent_price numeric DEFAULT 600,monthly_summer_rate numeric DEFAULT 900,
        monthly_winter_rate numeric DEFAULT 600,electric_meter_reading numeric,notes text);
      CREATE TABLE rv_sites(id bigserial PRIMARY KEY,site_number text,river_category text DEFAULT 'off_river');
      CREATE TABLE reservation_site_stays(reservation_id bigint,site_id bigint,arrival_date date,leave_date date);
      CREATE TABLE monthly_meter_readings(id bigserial PRIMARY KEY,reservation_id bigint,reading numeric,reading_date date,note text,
        previous_reading numeric,usage_kwh numeric CHECK(usage_kwh>=0),electric_charge numeric,created_at timestamptz DEFAULT now());
      CREATE TABLE monthly_recurring_charges(id bigserial PRIMARY KEY,reservation_id bigint,description text,amount numeric,active boolean);
      CREATE TABLE monthly_rate_settings(id boolean PRIMARY KEY,on_river_summer_rate numeric,on_river_winter_rate numeric,off_river_summer_rate numeric,off_river_winter_rate numeric);
      CREATE TABLE text_messages(sid text PRIMARY KEY,to_number text,body text,status text,message_at timestamptz,direction text);
      INSERT INTO monthly_rate_settings VALUES(true,1100,700,900,600);
      INSERT INTO customers VALUES(244,'Jodi','Hoffman','5415550244'),(293,'Dan','White','5415550293'),
        (369,'Brenda','Booker','5415550369'),(876,'Tim','Sandiford','5415550876'),(974,'Kim','Foster','5415550974'),
        (256,'Mary','Nollette','5415550256'),(994,'Caden','Cummings','5415550994'),(897,'Wrong','Identity','5415550897');
      INSERT INTO reservations(id,customer_id) SELECT id,id FROM customers;
      INSERT INTO rv_sites(site_number) VALUES('3'),('D'),('24'),('H'),('G'),('L'),('Q'),('2');
      INSERT INTO reservation_site_stays SELECT c.id,s.id,'2026-09-01','2027-05-01' FROM customers c JOIN rv_sites s
        ON s.site_number=CASE c.id WHEN 244 THEN '3' WHEN 293 THEN 'D' WHEN 369 THEN '24' WHEN 876 THEN 'H'
          WHEN 974 THEN 'G' WHEN 256 THEN 'L' WHEN 994 THEN 'Q' WHEN 897 THEN '2' END;
      INSERT INTO monthly_meter_readings(reservation_id,reading,reading_date,previous_reading,usage_kwh,electric_charge) VALUES
        (244,55067,'2026-10-01',54732,335,0),(244,56249,'2026-11-30',NULL,NULL,NULL),
        (293,6825,'2026-10-01',6486,339,0),(293,8134,'2026-11-30',6825,1309,222.53),
        (369,9042,'2026-10-07',8639,403,0),(369,10620,'2026-11-30',9042,1578,268.26),
        (876,60797,'2026-10-31',NULL,NULL,NULL),(876,60919,'2026-11-30',60797,122,20.74),
        (974,34821,'2026-10-17',NULL,NULL,NULL),(974,35085,'2026-11-02',34821,264,44.88),
        (256,41202,'2026-10-01',40445,757,53.69),(994,74710,'2026-10-31',NULL,NULL,NULL),
        (994,75764,'2026-11-30',74710,1054,179.18);
      UPDATE reservations r SET electric_meter_reading=(SELECT reading FROM monthly_meter_readings m WHERE m.reservation_id=r.id ORDER BY reading_date DESC LIMIT 1);`);
    await pool.query(await readFile(new URL('../../sql/2026-11-30_winter_electricity_no_allowance.sql', import.meta.url), 'utf8'));
    const migration = await readFile(new URL('../../sql/2026-11-30_import_october_31_meter_corrections.sql', import.meta.url), 'utf8');
    await pool.query(migration);
    const sources = (await pool.query('SELECT *,reading_date::text FROM monthly_meter_correction_sources ORDER BY source_key')).rows;
    assert.equal(sources.length, 31); assert.ok(sources.every(row => row.reading_date === '2026-10-31'));
    assert.equal(sources.find(row => row.source_key === 'left-H').result, 'ALREADY HAS OCTOBER 31');
    assert.equal(sources.find(row => row.source_key === 'left-2').result, 'REVIEW IDENTITY');
    assert.equal(sources.find(row => row.source_key === 'right-E').result, 'REVIEW SOURCE ONLY');
    assert.equal(sources.find(row => row.source_key === 'right-I').result, 'MISSING READING');
    const november = (await pool.query("SELECT reservation_id,previous_reading,usage_kwh,electric_charge FROM monthly_meter_readings WHERE reading_date='2026-11-30' ORDER BY reservation_id")).rows;
    const jodi = november.find(row => Number(row.reservation_id) === 244);
    assert.equal(Number(jodi.previous_reading), 55588); assert.equal(Number(jodi.usage_kwh), 661); assert.equal(Number(jodi.electric_charge), 112.37);
    assert.equal(Number(november.find(row => Number(row.reservation_id) === 293).usage_kwh), 739);
    assert.equal(Number(november.find(row => Number(row.reservation_id) === 369).usage_kwh), 534);
    assert.equal(Number(november.find(row => Number(row.reservation_id) === 876).usage_kwh), 122);
    assert.equal(Number(november.find(row => Number(row.reservation_id) === 994).usage_kwh), 1054);
    assert.equal(Number((await pool.query('SELECT electric_meter_reading FROM reservations WHERE id=244')).rows[0].electric_meter_reading), 56249);
    const audit = (await pool.query('SELECT *,old_previous_date::text FROM monthly_meter_corrections ORDER BY id')).rows;
    assert.equal(Number(audit.find(row => Number(row.reservation_id) === 244).old_usage_kwh), 1182);
    assert.equal(audit.find(row => Number(row.reservation_id) === 244).old_previous_date, '2026-10-01');
    assert.equal(audit.find(row => Number(row.reservation_id) === 369).old_previous_date, '2026-10-07');
    assert.ok(!audit.some(row => [876,994].includes(Number(row.reservation_id))));
    await pool.query(migration);
    assert.deepEqual((await pool.query('SELECT *,old_previous_date::text FROM monthly_meter_corrections ORDER BY id')).rows, audit);
    assert.equal((await pool.query("SELECT count(*) FROM monthly_meter_readings WHERE reservation_id=244 AND reading_date='2026-10-31'")).rows[0].count, '1');
    const tokens = {
      old: { reservationId: 244, customAmount: 800.94, description: 'Rent for December 2026 and electricity for November 2026' },
      corrected: { reservationId: 244, customAmount: 712.37, description: 'Rent for December 2026 and electricity for November 2026' },
    };
    await pool.query(`INSERT INTO text_messages VALUES('old','+15415550244','Electricity for November 2026: $200.94 https://park/?pay=old','delivered','2026-11-30 20:00Z','outbound-api')`);
    let result = await loadElectricityCorrections(pool, token => tokens[token]);
    assert.equal(result.recipients.length, 1); assert.equal(Number(result.recipients[0].reservationId), 244);
    assert.equal(result.recipients[0].total, 712.37);
    assert.match(result.skipped.find(row => Number(row.reservationId) === 293).reason, /No previously sent/);
    assert.equal((await pool.query('SELECT count(*) FROM text_messages')).rows[0].count, '1');
    await pool.query(`INSERT INTO text_messages VALUES('new','+15415550244','Electricity for November 2026: $112.37 https://park/?pay=corrected','delivered','2026-11-30 21:00Z','outbound-api')`);
    result = await loadElectricityCorrections(pool, token => tokens[token]);
    assert.equal(result.recipients.length, 0); assert.match(result.skipped.find(row => Number(row.reservationId) === 244).reason, /already sent/);
    await pool.query(`DELETE FROM text_messages WHERE sid='new'; UPDATE reservations SET notes='Guest did not opt in to text messages.' WHERE id=244`);
    result = await loadElectricityCorrections(pool, token => tokens[token]);
    assert.equal(result.recipients.length, 0); assert.match(result.skipped.find(row => Number(row.reservationId) === 244).reason, /opted out/);
  } finally { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await pool.end(); }
});
