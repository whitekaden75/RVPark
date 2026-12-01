import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { loadMonthlyBilling, registerMonthlyBillingRoutes } from './monthly-billing.js';

const databaseUrl = process.env.RVPARK_TEST_DATABASE_URL;
if (databaseUrl && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname)) throw new Error('Use a disposable local database.');

test('PostgreSQL persists usage across reloads, retries safely, and migrates seasonal rates without losing agreements', { skip: !databaseUrl }, async () => {
  const schema = `monthly_billing_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public` });
  try {
    await pool.query(`CREATE SCHEMA ${schema};
      CREATE TABLE customers(id bigint PRIMARY KEY,first_name text,last_name text);
      CREATE TABLE reservations(id bigint PRIMARY KEY,customer_id bigint,status text DEFAULT 'active',billing_mode text DEFAULT 'monthly',
        reservation_term text DEFAULT 'standard',monthly_classification boolean DEFAULT false,monthly_rent_price numeric,
        monthly_summer_rate numeric,monthly_winter_rate numeric,monthly_billing_day integer,electric_meter_reading numeric);
      CREATE TABLE rv_sites(id bigint PRIMARY KEY,site_number text,river_category text);
      CREATE TABLE reservation_site_stays(reservation_id bigint,site_id bigint,arrival_date date,leave_date date);
      CREATE TABLE monthly_meter_readings(id bigserial PRIMARY KEY,reservation_id bigint,reading numeric,reading_date date,note text,
        import_source_key text,created_at timestamptz DEFAULT now());
      CREATE TABLE monthly_recurring_charges(id bigserial PRIMARY KEY,reservation_id bigint,description text,amount numeric,active boolean DEFAULT true);
      CREATE TABLE monthly_rate_settings(id boolean PRIMARY KEY,on_river_summer_rate numeric,on_river_winter_rate numeric,off_river_summer_rate numeric,off_river_winter_rate numeric);
      INSERT INTO monthly_rate_settings VALUES(true,1100,700,900,600);
      INSERT INTO customers SELECT n,'Guest',n::text FROM generate_series(1,6) n;
      INSERT INTO reservations(id,customer_id,monthly_rent_price,monthly_winter_rate) VALUES(1,1,1100,750),(2,2,900,NULL),(3,3,900,NULL),(4,4,100,NULL),(5,5,1800,NULL),(6,6,900,NULL);
      UPDATE reservations SET billing_mode='standard' WHERE id=4;
      UPDATE reservations SET electric_meter_reading=500 WHERE id=6;
      INSERT INTO rv_sites VALUES(1,'1','normal_river'),(2,'2','off_river'),(3,'3','off_river'),(4,'4','off_river'),(5,'Cabin',NULL),(6,'6','off_river');
      INSERT INTO reservation_site_stays SELECT n,n,'2026-08-01','9999-12-31' FROM generate_series(1,6) n WHERE n<>4;
      INSERT INTO reservation_site_stays VALUES(4,4,'2026-11-01','2026-11-03');
      INSERT INTO monthly_recurring_charges(reservation_id,description,amount) VALUES(2,'Storage',25);
      INSERT INTO monthly_meter_readings(reservation_id,reading,reading_date,import_source_key) VALUES(1,1000,'2026-10-01','first-source'),(2,2000,'2026-10-01',NULL);
      CREATE TABLE bookkeeping_monthly_utility_sources(source_key text,reservation_id bigint,source_kind text,usage_kwh numeric);
      INSERT INTO bookkeeping_monthly_utility_sources VALUES('first-source',1,'rv_meter',600);`);
    const migration = await readFile(new URL('../../sql/2026-11-30_monthly_meter_usage_and_seasonal_rates.sql', import.meta.url), 'utf8');
    const winterMigration = await readFile(new URL('../../sql/2026-11-30_winter_electricity_no_allowance.sql', import.meta.url), 'utf8');
    await pool.query(migration);
    await pool.query(winterMigration);
    const rates = (await pool.query('SELECT id,monthly_rent_price,monthly_summer_rate,monthly_winter_rate FROM reservations ORDER BY id')).rows;
    assert.equal(Number(rates[0].monthly_winter_rate), 750);
    assert.equal(Number(rates[1].monthly_winter_rate), 600);
    assert.equal(Number(rates[1].monthly_summer_rate), 900);
    assert.equal(Number(rates[3].monthly_rent_price), 100); assert.equal(rates[3].monthly_winter_rate, null);
    assert.equal(Number(rates[4].monthly_winter_rate), 1800);
    await pool.query(migration);
    await pool.query(winterMigration);
    assert.deepEqual((await pool.query('SELECT id,monthly_rent_price,monthly_summer_rate,monthly_winter_rate FROM reservations ORDER BY id')).rows, rates);
    assert.equal(Number((await pool.query('SELECT usage_kwh FROM monthly_meter_readings WHERE reservation_id=1')).rows[0].usage_kwh), 600);

    const getReservation = async (db, id) => {
      const raw = (await db.query('SELECT * FROM reservations WHERE id=$1', [id])).rows[0];
      if (!raw) return null;
      const stays = (await db.query(`SELECT st.reservation_id,s.site_number,s.river_category,st.arrival_date::text,st.leave_date::text
        FROM reservation_site_stays st JOIN rv_sites s ON s.id=st.site_id WHERE st.reservation_id=$1`, [id])).rows;
      const statement = (await loadMonthlyBilling(db, [raw], stays, '2026-11-30')).get(String(id));
      return { ...raw, siteStays: stays, monthlyStatement: statement };
    };
    const handlers = new Map(), notifications = [];
    const app = Object.fromEntries(['get', 'post', 'put'].map(method => [method, (path, fn) => handlers.set(`${method} ${path}`, fn)]));
    registerMonthlyBillingRoutes(app, { pool, getReservation, notify: event => notifications.push(event), now: () => new Date('2026-11-30T20:00:00Z') });
    const call = async (method, endpoint, id, body = {}, query = {}) => {
      const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
      await handlers.get(`${method} /api/reservations/:id/${endpoint}`)({ params: { id }, body, query }, res);
      return res;
    };
    const saved = await call('post', 'monthly-meter-readings', 2, { reading: 2700, readingDate: '2026-11-15', sendBillingMessage: true });
    assert.equal(saved.code, 201, saved.body.message);
    assert.equal(saved.body.previous_reading, 2000); assert.equal(saved.body.usage, 700); assert.equal(saved.body.electricCharge, 119);
    assert.equal(saved.body.monthlyStatement.total, 744);
    const retry = await call('post', 'monthly-meter-readings', 2, { reading: 2700, readingDate: '2026-11-15' });
    assert.equal(retry.body.usage, 700);
    assert.equal((await pool.query('SELECT count(*) FROM monthly_meter_readings WHERE reservation_id=2')).rows[0].count, '2');
    const reloaded = await call('get', 'monthly-statement', 2, {}, { month: '2026-11' });
    assert.equal(reloaded.code, 200); assert.equal(reloaded.body.usage, 700); assert.equal(reloaded.body.total, 744);
    const history = await call('get', 'monthly-meter-readings', 2);
    assert.equal(history.body[0].previous_reading, 2000); assert.equal(history.body[0].usage_kwh, 700);
    const baseline = await call('post', 'monthly-meter-readings', 3, { reading: 90000, readingDate: '2026-11-01' });
    assert.equal(baseline.code, 201); assert.equal(baseline.body.usage, null); assert.equal(baseline.body.monthlyStatement.electricCharge, 0);
    const legacyBaseline = await call('post', 'monthly-meter-readings', 6, { reading: 1200, readingDate: '2026-11-01' });
    assert.equal(legacyBaseline.body.usage, 700);
    for (const body of [{ reading: '' }, { reading: -1 }, { reading: 2600, readingDate: '2026-11-16' },
      { reading: 2800, readingDate: '2026-11-01' }, { reading: 2800, readingDate: '2026-12-01' }]) {
      assert.ok((await call('post', 'monthly-meter-readings', 2, body)).code >= 400);
    }
    assert.equal((await pool.query('SELECT count(*) FROM monthly_meter_readings WHERE reservation_id=2')).rows[0].count, '2');
    const summer = await call('get', 'monthly-statement', 2, {}, { month: '2027-05' });
    assert.equal(summer.body.rent, 900); assert.equal(summer.body.usage, null);
    const april = await call('get', 'monthly-statement', 2, {}, { month: '2027-04' });
    assert.equal(april.body.rent, 600);
    const october = await call('get', 'monthly-statement', 1, {}, { month: '2026-10' });
    assert.equal(october.body.rent, 1100); assert.equal(october.body.usage, 600);
    const advance = await call('get', 'monthly-statement', 1, {}, { month: '2026-10', rentMonth: '2026-11' });
    assert.equal(advance.code, 200); assert.equal(advance.body.rent, 750); assert.equal(advance.body.usage, 600);
    assert.equal(advance.body.electricCharge, 27); assert.equal(advance.body.total, 777);
    const advanceSummer = await call('get', 'monthly-statement', 2, {}, { month: '2027-04', rentMonth: '2027-05' });
    assert.equal(advanceSummer.body.rent, 900); assert.equal(advanceSummer.body.rentMonth, '2027-05');
    assert.equal((await call('get', 'monthly-statement', 2, {}, { month: '2026-11', rentMonth: '2026-13' })).code, 400);
    const settings = await call('put', 'monthly-settings', 2, { monthlySummerRate: 950, monthlyWinterRate: 0, monthlyBillingDay: 1 });
    assert.equal(settings.code, 200, settings.body.message);
    assert.equal(Number(settings.body.monthly_winter_rate), 0); assert.equal(Number(settings.body.monthly_summer_rate), 950);
    assert.ok(notifications.every(event => !String(event.reason).includes('text')));
    // A later legacy SQL import without explicit snapshots still has a difference.
    await pool.query("INSERT INTO monthly_meter_readings(reservation_id,reading,reading_date) VALUES(2,2900,'2026-11-20')");
    const multi = await call('get', 'monthly-statement', 2, {}, { month: '2026-11' });
    assert.equal(multi.body.usage, 900); assert.equal(multi.body.electricCharge, 153);
    const concurrent = await Promise.all([1,2].map(() => call('post', 'monthly-meter-readings', 2, { reading: 3000, readingDate: '2026-11-25' })));
    assert.ok(concurrent.every(result => result.code === 201 && result.body.usage === 100));
    assert.equal(concurrent[0].body.id, concurrent[1].body.id);
    assert.equal((await pool.query('SELECT count(*) FROM monthly_meter_readings WHERE reservation_id=2')).rows[0].count, '4');
    await pool.query(`INSERT INTO monthly_meter_readings(reservation_id,reading,reading_date,previous_reading,usage_kwh,electric_charge)
      VALUES(1,56249,'2026-11-30',55067,1182,125.94),(1,55067,'2026-10-30',53885,1182,125.94)`);
    await pool.query(winterMigration);await pool.query(winterMigration);
    const corrected=(await pool.query("SELECT reading_date::text,electric_charge FROM monthly_meter_reading_details WHERE reservation_id=1 AND usage_kwh=1182 ORDER BY reading_date")).rows;
    assert.equal(Number(corrected[0].electric_charge),125.94);
    assert.equal(Number(corrected[1].electric_charge),200.94);
    for (const [date,expected] of [['2027-04-30',200.94],['2027-05-01',125.94],['2026-10-31',125.94],['2026-11-01',200.94]]) {
      assert.equal(Number((await pool.query('SELECT monthly_electricity_charge(1182,$1::date) AS charge',[date])).rows[0].charge),expected);
    }
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
