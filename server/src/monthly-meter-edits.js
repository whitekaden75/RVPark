import { createHash } from 'node:crypto';
import { isMonthlyAccount } from './bookkeeping-lodging.js';
import { meterReading } from './monthly-billing.js';
import { monthlyElectricity, pacificDate } from './monthly-rates.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const sameId = (a, b) => String(a) === String(b);
const order = (a, b) => a.reading_date.localeCompare(b.reading_date) || (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
const nullable = value => value == null ? null : Number(value);

export function planMeterEdit(readings, readingId, body = {}, today = pacificDate()) {
  const reading = Number(body.reading), readingDate = body.readingDate;
  if (!['string', 'number'].includes(typeof body.reading) || String(body.reading).trim() === '' || !Number.isFinite(reading) || reading < 0) throw fail('Enter a valid non-negative meter reading.');
  if (typeof readingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(readingDate)
    || !Number.isFinite(Date.parse(readingDate)) || new Date(readingDate).toISOString().slice(0, 10) !== readingDate || readingDate > today) throw fail('Choose a valid meter date that is today or earlier.');
  if (typeof body.note !== 'string' || body.note.length > 500) throw fail('Enter a note of 500 characters or fewer.');
  const before = readings.map(meterReading).sort(order);
  const index = before.findIndex(row => sameId(row.id, readingId));
  if (index < 0) throw fail('Meter reading not found on this booking.', 404);
  const original = before[index];
  const after = before.map(row => ({ ...row }));
  const target = after[index];
  Object.assign(target, { reading, reading_date: readingDate, note: body.note.trim() });
  if ([...after].sort(order).some((row, i) => !sameId(row.id, before[i].id))) throw fail('Keep the date between the neighboring readings so the meter history stays in order.', 409);
  const numericChange = reading !== original.reading;
  if (numericChange || readingDate !== original.reading_date) {
    const previous = index > 0 ? before[index - 1].reading : nullable(original.previous_reading)
      ?? (original.usage_kwh == null ? null : original.reading - original.usage_kwh);
    if (previous != null && reading < previous) throw fail('The corrected reading cannot be lower than its previous reading. Verify a rollover or replacement separately.', 409);
    if (index > 0 && original.previous_reading != null && original.previous_reading !== previous) throw fail('This interval has a separate meter baseline. Verify the replacement or imported usage before editing it.', 409);
    target.previous_reading = previous;
    target.usage_kwh = previous == null ? null : reading - previous;
    target.electric_charge = target.usage_kwh == null ? null : monthlyElectricity(target.usage_kwh, readingDate).electricCharge;
    const next = after[index + 1];
    if (next && numericChange) {
      if (next.previous_reading != null && next.previous_reading !== original.reading) throw fail('The following interval has a separate meter baseline. Verify the replacement or imported usage before editing it.', 409);
      if (next.reading < reading) throw fail('The corrected reading cannot exceed the following reading.', 409);
      next.previous_reading = reading;
      next.usage_kwh = next.reading - reading;
      next.electric_charge = monthlyElectricity(next.usage_kwh, next.reading_date).electricCharge;
    }
  }
  const changes = after.flatMap((row, i) => JSON.stringify(row) === JSON.stringify(before[i]) ? [] : [{ before: before[i], after: row }]);
  const months = [...new Set(changes.flatMap(change => [change.before.reading_date.slice(0, 7), change.after.reading_date.slice(0, 7)]))].sort();
  function summary(rows, month) {
    const known = rows.filter(row => row.reading_date.slice(0, 7) === month && row.usage_kwh != null);
    const usage = known.length ? known.reduce((sum, row) => sum + row.usage_kwh, 0) : null;
    return { usage, electricCharge: monthlyElectricity(usage, `${month}-01`).electricCharge };
  }
  const affectedMonths = months.map(month => ({ month, before: summary(before, month), after: summary(after, month) }));
  const token = createHash('sha256').update(JSON.stringify({ before, readingId: String(readingId), reading, readingDate, note: target.note })).digest('hex');
  return { token, changes, affectedMonths, readings: after };
}

export function registerMonthlyMeterEditRoutes(app, { pool, getReservation, notify = () => {}, now = () => new Date() }) {
  const fields = 'id,reading,reading_date::text,note,created_at,previous_reading,usage_kwh,electric_charge';
  function handler(save) {
    return async (req, res) => {
      let client;
      try {
        if (!/^[1-9]\d*$/.test(String(req.params.id)) || !/^[1-9]\d*$/.test(String(req.params.readingId))) throw fail('Choose a booking and meter reading.');
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='5s'");
        const locked = await client.query('SELECT id FROM reservations WHERE id=$1 FOR UPDATE', [req.params.id]);
        if (!locked.rowCount) throw fail('Reservation not found.', 404);
        const reservation = await getReservation(client, req.params.id);
        if (!reservation || !sameId(reservation.id, req.params.id) || reservation.merged_into_reservation_id) throw fail('Open the combined booking to edit its meter history.', 409);
        if (!isMonthlyAccount(reservation, reservation.siteStays)) throw fail('This booking is not a monthly account.', 409);
        const rows = (await client.query(`SELECT ${fields} FROM monthly_meter_reading_details
          WHERE reservation_id=$1 ORDER BY reading_date,id`, [req.params.id])).rows;
        const plan = planMeterEdit(rows, req.params.readingId, req.body, pacificDate(now()));
        if (save) {
          if (req.body.previewToken !== plan.token) throw fail('The readings or edit changed. Review the updated calculations before saving.', 409);
          if (plan.changes.length) {
            for (const { after } of plan.changes) {
              await client.query(`UPDATE monthly_meter_readings SET reading=$3,reading_date=$4::date,note=$5,
                previous_reading=$6,usage_kwh=$7,electric_charge=$8 WHERE reservation_id=$1 AND id=$2`,
              [req.params.id, after.id, after.reading, after.reading_date, after.note, after.previous_reading, after.usage_kwh, after.electric_charge]);
            }
            await client.query('UPDATE reservations SET electric_meter_reading=$2 WHERE id=$1', [req.params.id, plan.readings.at(-1).reading]);
            await client.query(`INSERT INTO monthly_meter_edit_history
              (reservation_id,meter_reading_id,before_readings,after_readings,affected_months,admin_user_id)
              VALUES($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6)`, [req.params.id, req.params.readingId,
              JSON.stringify(plan.changes.map(change => change.before)), JSON.stringify(plan.changes.map(change => change.after)),
              JSON.stringify(plan.affectedMonths), req.adminUser.id]);
          }
        }
        await client.query('COMMIT');
        if (save && plan.changes.length) notify({ reason: 'monthly_meter_edited', reservationId: Number(req.params.id) });
        res.json({ ...plan, readings: [...plan.readings].reverse() });
      } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        const missing = ['42P01', '42703'].includes(error.code);
        res.status(missing ? 503 : error.status || 500).json({ message: missing
          ? 'Run sql/2026-12-03_monthly_payment_tracking_and_meter_edits.sql after the monthly meter usage migrations before saving meter edits.'
          : error.status ? error.message : 'Unable to review or save this meter edit. Please try again.' });
      } finally { client?.release(); }
    };
  }
  app.post('/api/reservations/:id/monthly-meter-readings/:readingId/preview', handler(false));
  app.put('/api/reservations/:id/monthly-meter-readings/:readingId', handler(true));
}
