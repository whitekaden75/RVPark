import { isMonthlyAccount } from './bookkeeping-lodging.js';
import { defaultMonthlyRates, monthlyRateForDate, monthlySeason, monthlyElectricity, pacificDate } from './monthly-rates.js';

const money = value => Math.round(Number(value) * 100) / 100;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const numeric = value => value == null ? null : Number(value);
export function meterReading(row) {
  return { ...row, reading: numeric(row.reading), previous_reading: numeric(row.previous_reading),
    usage_kwh: numeric(row.usage_kwh), electric_charge: numeric(row.electric_charge) };
}

export function monthlyStatement({ reservation, stays, rates, readings = [], charges = [], month, rentMonth = month, today }) {
  const seasonal = monthlyRateForDate(reservation, stays, rates, `${rentMonth}-01`);
  const intervals = readings.filter(row => row.reading_date.slice(0, 7) === month && row.reading_date <= today);
  const confirmed = intervals.filter(row => row.usage_kwh != null);
  const usage = confirmed.length ? confirmed.reduce((sum, row) => sum + Number(row.usage_kwh), 0) : null;
  // Electricity uses its own service month, independently of advance rent.
  // Apply the summer allowance once to the month's combined usage.
  const electricity = monthlyElectricity(usage, `${month}-01`);
  const recurringCharges = charges.map(row => ({ description: row.description, amount: Number(row.amount) }));
  const recurringTotal = money(recurringCharges.reduce((sum, row) => sum + row.amount, 0));
  return { month, electricMonth: month, rentMonth, ...seasonal, usage, ...electricity, recurringCharges, recurringTotal,
    total: seasonal.rent == null ? null : money(seasonal.rent + recurringTotal + electricity.electricCharge),
    meterReadings: intervals.map(meterReading),
    latestReading: readings.find(row => row.reading_date <= today) ? meterReading(readings.find(row => row.reading_date <= today)) : null };
}

// Batch the lookups for the entire reservation list; never issue one query per guest.
export async function loadMonthlyBilling(queryable, reservations, stays, date = pacificDate(), asOf = date, rentMonth = date.slice(0, 7)) {
  const accounts = reservations.filter(row => !['canceled', 'cancelled'].includes(row.status)
    && isMonthlyAccount(row, stays.filter(stay => String(stay.reservation_id ?? row.id) === String(row.id))));
  if (!accounts.length) return new Map();
  const ids = accounts.map(row => row.id);
  // queryable can be a transaction client, which must execute queries in order.
  const settings = await queryable.query('SELECT * FROM monthly_rate_settings WHERE id=true');
  const readings = await queryable.query(`SELECT id,reservation_id,reading,reading_date::text,note,created_at,previous_reading,usage_kwh,electric_charge
    FROM monthly_meter_reading_details WHERE reservation_id=ANY($1::bigint[]) AND reading_date<=$2::date
    ORDER BY reservation_id,reading_date DESC,id DESC`, [ids, date < asOf ? date : asOf]);
  const charges = await queryable.query('SELECT reservation_id,description,amount FROM monthly_recurring_charges WHERE reservation_id=ANY($1::bigint[]) AND active=true ORDER BY id', [ids]);
  return new Map(accounts.map(reservation => [String(reservation.id), monthlyStatement({ reservation,
    stays: stays.filter(row => String(row.reservation_id ?? reservation.id) === String(reservation.id)),
    rates: settings.rows[0] || defaultMonthlyRates,
    readings: readings.rows.filter(row => String(row.reservation_id) === String(reservation.id)),
    charges: charges.rows.filter(row => String(row.reservation_id) === String(reservation.id)),
    month: date.slice(0, 7), rentMonth, today: date < asOf ? date : asOf })]));
}

export function withMonthlyBilling(reservation, statement) {
  return statement ? { ...reservation, monthly_rent_price: statement.rent,
    monthly_summer_rate: statement.summerRate, monthly_winter_rate: statement.winterRate,
    monthly_billing: statement } : reservation;
}

export function registerMonthlyBillingRoutes(app, { pool, getReservation, notify = () => {}, now = () => new Date() }) {
  const errorResponse = (res, error) => res.status(['42P01', '42703'].includes(error.code) ? 503 : error.status || 500)
    .json({ message: ['42P01', '42703'].includes(error.code)
      ? 'Run sql/2026-11-30_monthly_meter_usage_and_seasonal_rates.sql before using monthly statements and meters.'
      : error.status ? error.message : 'Unable to save or load monthly billing. Please try again.' });

  app.get('/api/reservations/:id/monthly-meter-readings', async (req, res) => {
    try {
      const result = await pool.query(`SELECT id,reading,reading_date::text,note,created_at,previous_reading,usage_kwh,electric_charge
        FROM monthly_meter_reading_details WHERE reservation_id=$1 ORDER BY reading_date DESC,id DESC`, [req.params.id]);
      res.json(result.rows.map(meterReading));
    } catch (error) { errorResponse(res, error); }
  });

  app.post('/api/reservations/:id/monthly-meter-readings', async (req, res) => {
    let client;
    try {
      const today = pacificDate(now());
      const raw = req.body?.reading;
      const reading = Number(raw);
      const readingDate = req.body?.readingDate || today;
      if (!['number', 'string'].includes(typeof raw) || String(raw).trim() === ''
        || !Number.isFinite(reading) || reading < 0) throw fail('Enter a valid non-negative meter reading.');
      if (!validDate(readingDate) || readingDate > today) throw fail('Choose a valid meter date that is today or earlier.');
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      const locked = await client.query('SELECT id,electric_meter_reading FROM reservations WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!locked.rowCount) throw fail('Reservation not found.', 404);
      const reservation = await getReservation(client, req.params.id);
      if (String(reservation.id) !== String(req.params.id)) throw fail('Open the combined booking before recording a meter.', 409);
      if (!['active', 'pending'].includes(reservation.status)) throw fail('Only active or pending monthly bookings can record a meter.', 409);
      if (!isMonthlyAccount(reservation, reservation.siteStays)) throw fail('This booking is not a monthly account.', 409);
      const previous = (await client.query(`SELECT id,reading,reading_date::text FROM monthly_meter_readings
        WHERE reservation_id=$1 ORDER BY reading_date DESC,id DESC LIMIT 1`, [req.params.id])).rows[0];
      let saved;
      // A retry of the latest save returns its original difference, not zero usage.
      if (previous && previous.reading_date === readingDate && Number(previous.reading) === reading) {
        saved = (await client.query('SELECT *,reading_date::text FROM monthly_meter_reading_details WHERE id=$1', [previous.id])).rows[0];
      } else {
        if (previous && readingDate < previous.reading_date) throw fail('The date must be on or after the latest saved meter reading.', 409);
        const previousReading = numeric(previous?.reading ?? locked.rows[0].electric_meter_reading);
        if (previousReading != null && reading < previousReading) throw fail('The meter is lower than its previous reading. Verify a rollover or replacement before saving.', 409);
        const usage = previousReading == null ? null : reading - previousReading;
        const charge = usage == null ? null : monthlyElectricity(usage, readingDate).electricCharge;
        saved = (await client.query(`INSERT INTO monthly_meter_readings
          (reservation_id,reading,reading_date,note,previous_reading,usage_kwh,electric_charge)
          VALUES($1,$2,$3::date,$4,$5,$6,$7)
          RETURNING id,reading,reading_date::text,note,created_at,previous_reading,usage_kwh,electric_charge`,
        [req.params.id, reading, readingDate, String(req.body?.note || ''), previousReading, usage, charge])).rows[0];
        await client.query('UPDATE reservations SET electric_meter_reading=$2 WHERE id=$1', [req.params.id, reading]);
      }
      const updated = await getReservation(client, req.params.id);
      await client.query('COMMIT');
      notify({ reason: 'monthly_meter_saved' });
      res.status(201).json({ ...meterReading(saved), usage: numeric(saved.usage_kwh),
        previousReading: numeric(saved.previous_reading), electricCharge: numeric(saved.electric_charge), monthlyStatement: updated.monthlyStatement });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      errorResponse(res, error);
    } finally { client?.release(); }
  });

  app.get('/api/reservations/:id/monthly-statement', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    let client;
    try {
      const today = pacificDate(now());
      const month = req.query?.month || today.slice(0, 7);
      const rentMonth = req.query?.rentMonth || month;
      if (!validDate(`${month}-01`)) throw fail('Choose a valid billing month.');
      if (!validDate(`${rentMonth}-01`)) throw fail('Choose a valid rent month.');
      client = await pool.connect();
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const reservation = await getReservation(client, req.params.id);
      if (!reservation) throw fail('Reservation not found.', 404);
      if (String(reservation.id) !== String(req.params.id)) throw fail('Open the combined booking to prepare a statement.', 409);
      if (!isMonthlyAccount(reservation, reservation.siteStays)) throw fail('This booking is not a monthly account.', 409);
      // Use the original agreement and the requested statement month, not today's rent.
      const raw = (await client.query('SELECT * FROM reservations WHERE id=$1', [req.params.id])).rows[0];
      const billingDate = month === today.slice(0, 7) ? today
        : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
      const statement = (await loadMonthlyBilling(client, [raw], reservation.siteStays, billingDate, today, rentMonth)).get(String(raw.id));
      if (!statement) throw fail('Only a current monthly account can prepare a statement.', 409);
      await client.query('COMMIT');
      res.json(statement);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      errorResponse(res, error);
    } finally { client?.release(); }
  });

  app.put('/api/reservations/:id/monthly-settings', async (req, res) => {
    let client;
    try {
      const body = req.body || {}, day = Number(body.monthlyBillingDay);
      if (!Number.isInteger(day) || day < 1 || day > 31) throw fail('Enter a billing day from 1 to 31.');
      for (const key of ['monthlyRentPrice', 'monthlySummerRate', 'monthlyWinterRate']) {
        if (body[key] != null && body[key] !== '' && (!Number.isFinite(Number(body[key])) || Number(body[key]) < 0)) throw fail('Monthly rates must be zero or greater.');
      }
      client = await pool.connect();
      await client.query('BEGIN');
      const row = (await client.query('SELECT * FROM reservations WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!row) throw fail('Reservation not found.', 404);
      if (row.merged_into_reservation_id) throw fail('Open the combined booking to edit monthly rates.', 409);
      const season = monthlySeason(pacificDate(now()));
      const summer = body.monthlySummerRate ?? row.monthly_summer_rate;
      const winter = body.monthlyWinterRate ?? row.monthly_winter_rate;
      const numberOrNull = value => value == null || value === '' ? null : Number(value);
      const summerRate = numberOrNull(summer), winterRate = numberOrNull(winter);
      const legacyRate = numberOrNull(body.monthlyRentPrice);
      await client.query(`UPDATE reservations SET monthly_summer_rate=$2,monthly_winter_rate=$3,
        monthly_rent_price=COALESCE($4,monthly_rent_price),monthly_billing_day=$5 WHERE id=$1`,
      [req.params.id, summerRate ?? (season === 'summer' ? legacyRate : null),
        winterRate ?? (season === 'winter' ? legacyRate : null),
        (season === 'winter' ? winterRate : summerRate) ?? legacyRate, day]);
      const updated = await getReservation(client, req.params.id);
      await client.query('COMMIT');
      notify({ reason: 'monthly_settings_saved' });
      res.json(updated);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      errorResponse(res, error);
    } finally { client?.release(); }
  });
}
