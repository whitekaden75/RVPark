import { normalizePhone } from './messaging.js';

const migration = 'Run sql/2026-12-31_text_failure_alerts.sql to turn on failed-text alerts.';
const footer = /\s*Reply STOP to unsubscribe or HELP for assistance\.\s*$/;
const reasons = {
  20003: 'The texting service rejected the park’s account sign-in. Check the Twilio settings.',
  21211: 'The phone number is not valid.',
  21214: 'The phone number is not valid.',
  21217: 'The phone number is not valid.',
  21408: 'Texting is not turned on for that country.',
  21610: 'The guest replied STOP, so the park number can no longer text them.',
  21612: 'That number cannot receive texts from the park number.',
  21614: 'That number is not a mobile phone.',
  30003: 'The phone is turned off or out of service.',
  30004: 'The guest or their carrier has blocked the message.',
  30005: 'The number is unknown or no longer in service.',
  30006: 'That number is a landline or cannot receive texts.',
  30007: 'The phone carrier blocked the message as spam.',
  30008: 'The phone carrier did not give a reason.',
  30032: 'The park’s toll-free number is not verified for texting.',
  30034: 'The park number is not registered for business texting.',
};

export const textFailureReason = (code, message = '') => reasons[code] || message || (code ? `Twilio error ${code}.` : 'No reason was given.');

// Only an explicit rejection proves nothing was sent. A timeout or provider
// outage can hide a text that Twilio already accepted.
export const isTextRejected = error => Number(error.status) >= 400 && Number(error.status) < 500 && Number(error.status) !== 408;

export function createTextFailures({ pool, notify = () => {}, logger = console }) {
  // An alert problem must never change the result of the text itself.
  async function safely(action) {
    try { return await action(); }
    catch (error) {
      logger.error('Unable to update failed-text alerts', error.code === '42P01' ? migration : error.code || error.message);
      return null;
    }
  }
  const changed = result => { if (result.rowCount) notify({ reason: 'messages_changed' }); };

  const recordSendFailure = ({ to, body, error }) => safely(async () => {
    const values = [normalizePhone(to), body || '', isTextRejected(error) ? 'failed' : 'uncertain',
      error.code ? String(error.code) : null, error.message || null];
    // Automatic retries of the same text update one alert instead of piling up.
    const updated = await pool.query(`UPDATE text_failure_alerts SET state=$3,error_code=$4,error_message=$5,failed_at=now()
      WHERE dismissed_at IS NULL AND message_sid IS NULL AND to_number=$1 AND body=$2`, values);
    changed(updated.rowCount ? updated : await pool.query(`INSERT INTO text_failure_alerts(to_number,body,state,error_code,error_message)
      VALUES($1,$2,$3,$4,$5)`, values));
  });

  // Twilio can repeat a status, and history can be synced again. One alert per
  // message, and only for recent texts, so old failures are not brought back.
  const recordDeliveryFailure = message => safely(async () => {
    changed(await pool.query(`INSERT INTO text_failure_alerts(message_sid,to_number,body,state,error_code)
      SELECT $1,$2,$3,$4,$5 WHERE $6::timestamptz > now()-interval '48 hours'
      ON CONFLICT(message_sid) DO NOTHING`, [message.sid, normalizePhone(message.to_number), message.body || '',
      message.status, message.error_code ? String(message.error_code) : null, message.message_at]));
  });

  // A successful resend of the same text clears the earlier alert.
  const resolve = ({ to, body, sid }) => safely(async () => {
    changed(await pool.query(`UPDATE text_failure_alerts SET dismissed_at=now(),dismissed_by='resent'
      WHERE dismissed_at IS NULL AND to_number=$1 AND body=$2 AND message_sid IS DISTINCT FROM $3`, [normalizePhone(to), body, sid]));
  });

  async function list() {
    // A status callback can beat the send response, so prefer the saved text.
    const { rows } = await pool.query(`SELECT a.id,a.state,a.error_message,a.failed_at,
      COALESCE(NULLIF(a.to_number,''),m.to_number) AS to_number,
      COALESCE(NULLIF(m.body,''),a.body) AS body, COALESCE(m.error_code::text,a.error_code) AS error_code
      FROM text_failure_alerts a LEFT JOIN text_messages m ON m.sid=a.message_sid
      WHERE a.dismissed_at IS NULL ORDER BY a.failed_at DESC,a.id DESC LIMIT 200`);
    if (!rows.length) return { alerts: [] };
    const phones = [...new Set(rows.map(row => normalizePhone(row.to_number)).filter(Boolean))];
    const guests = (await pool.query(`SELECT first_name,last_name,phone_number FROM customers
      WHERE right(regexp_replace(phone_number,'[^0-9]','','g'),10)=ANY($1::text[]) ORDER BY id DESC`,
    [phones.map(phone => phone.slice(-10))])).rows;
    return { alerts: rows.map(row => {
      const phone = normalizePhone(row.to_number);
      // Couples can share a number, and a returning guest can be saved twice.
      const names = [...new Set(guests.filter(guest => phone && normalizePhone(guest.phone_number) === phone)
        .map(guest => [guest.first_name, guest.last_name].filter(Boolean).join(' ').trim()).filter(Boolean))];
      return { id: String(row.id), name: names.join(' / '), phone, state: row.state, failedAt: row.failed_at,
        body: String(row.body || '').replace(footer, ''),
        reason: row.state === 'uncertain' ? 'The texting service did not confirm whether this was sent.'
          : textFailureReason(row.error_code, row.error_message) };
    }) };
  }

  async function dismiss(ids, by = '') {
    changed(await pool.query(`UPDATE text_failure_alerts SET dismissed_at=now(),dismissed_by=$2
      WHERE dismissed_at IS NULL AND id=ANY($1::bigint[])`, [ids, by]));
  }

  return { recordSendFailure, recordDeliveryFailure, resolve, list, dismiss };
}

export function registerTextFailureRoutes(app, failures) {
  const errorResponse = (res, error) => res.status(503).json({ setup: error.code === '42P01',
    message: error.code === '42P01' ? migration : 'Unable to check for failed texts. Please try again.' });
  app.get('/api/messages/failures', async (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try { return res.json(await failures.list()); }
    catch (error) { return errorResponse(res, error); }
  });
  app.post('/api/messages/failures/dismiss', async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(id => /^\d{1,18}$/.test(String(id)))) {
      return res.status(400).json({ message: 'Choose the failed texts to dismiss.' });
    }
    try {
      await failures.dismiss(ids.map(String), req.adminUser?.username || '');
      return res.json(await failures.list());
    } catch (error) { return errorResponse(res, error); }
  });
}
