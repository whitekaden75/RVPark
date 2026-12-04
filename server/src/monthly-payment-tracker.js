import { isMonthlyAccount } from './bookkeeping-lodging.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const monthValid = month => /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month || '');
const statusFields = 'reservation_id, billing_month::text, paid, updated_at::text';
const serialize = row => ({ reservationId: row.reservation_id, paymentMonth: row.billing_month.slice(0, 7),
  paid: row.paid, updatedAt: row.updated_at });

export function registerMonthlyPaymentTrackerRoutes(app, { pool, getReservation, notify = () => {} }) {
  function errorResponse(res, error) {
    const missing = ['42P01', '42703'].includes(error.code);
    return res.status(missing ? 503 : error.status || 500).json({ message: missing
      ? 'Run sql/2026-12-03_monthly_payment_tracking_and_meter_edits.sql before using month-by-month tracking.'
      : error.status ? error.message : 'Unable to load or save monthly payment tracking. Please try again.' });
  }

  app.get('/api/monthly/payment-tracker', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    let client;
    try {
      const year = String(req.query?.year || '');
      if (!/^[1-9]\d{3}$/.test(year) || Number(year) > 9998) throw fail('Choose a valid year.');
      const bounds = [`${year}-01-01`, `${Number(year) + 1}-01-01`];
      client = await pool.connect();
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const statuses = await client.query(`SELECT ${statusFields} FROM monthly_payment_status
        WHERE billing_month >= $1::date AND billing_month < $2::date`, bounds);
      // Only explicitly assigned receipts belong to a month. Never guess from receipt date.
      const payments = await client.query(`SELECT reservation_id,
        to_jsonb(p)->>'billing_month' AS billing_month, SUM(amount) AS amount, COUNT(*)::int AS payment_count
        FROM reservation_payment_events p
        WHERE to_jsonb(p)->>'billing_month' >= $1 AND to_jsonb(p)->>'billing_month' < $2
        GROUP BY reservation_id, to_jsonb(p)->>'billing_month'`, bounds);
      await client.query('COMMIT');
      res.json({ statuses: statuses.rows.map(serialize), payments: payments.rows.map(row => ({
        reservationId: row.reservation_id, paymentMonth: row.billing_month.slice(0, 7),
        amount: Number(row.amount), paymentCount: row.payment_count })) });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      errorResponse(res, error);
    } finally { client?.release(); }
  });

  app.put('/api/reservations/:id/monthly-payment-status/:month', async (req, res) => {
    let client;
    try {
      const { id, month } = req.params;
      if (!/^[1-9]\d*$/.test(String(id)) || !monthValid(month)) throw fail('Choose a booking and a valid month.');
      if (typeof req.body?.paid !== 'boolean' || !Object.hasOwn(req.body, 'expectedUpdatedAt')) throw fail('Refresh the month before marking it paid.');
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      const locked = await client.query('SELECT id FROM reservations WHERE id=$1 FOR UPDATE', [id]);
      if (!locked.rowCount) throw fail('Reservation not found.', 404);
      const reservation = await getReservation(client, id);
      if (!reservation || String(reservation.id) !== String(id) || reservation.merged_into_reservation_id) throw fail('Open the combined booking to update its monthly tracking.', 409);
      if (!isMonthlyAccount(reservation, reservation.siteStays)) throw fail('This booking is not a monthly account.', 409);
      const previous = (await client.query(`SELECT ${statusFields} FROM monthly_payment_status
        WHERE reservation_id=$1 AND billing_month=$2::date`, [id, `${month}-01`])).rows[0];
      if ((previous?.updated_at ?? null) !== req.body.expectedUpdatedAt) {
        throw fail('This month changed since you opened it. Refresh payments and review its status.', 409);
      }
      const saved = await client.query(`INSERT INTO monthly_payment_status
        (reservation_id,billing_month,paid,updated_by_admin_user_id) VALUES($1,$2::date,$3,$4)
        ON CONFLICT(reservation_id,billing_month) DO UPDATE SET paid=EXCLUDED.paid,
          updated_at=clock_timestamp(),updated_by_admin_user_id=EXCLUDED.updated_by_admin_user_id
        RETURNING ${statusFields}`, [id, `${month}-01`, req.body.paid, req.adminUser.id]);
      await client.query(`INSERT INTO monthly_payment_status_history(reservation_id,billing_month,paid,admin_user_id)
        VALUES($1,$2::date,$3,$4)`, [id, `${month}-01`, req.body.paid, req.adminUser.id]);
      await client.query('COMMIT');
      notify({ reason: 'monthly_payment_status_saved', reservationId: Number(id) });
      res.json(serialize(saved.rows[0]));
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      errorResponse(res, error);
    } finally { client?.release(); }
  });
}
