import { loadMonthlyBilling } from './monthly-billing.js';
import { normalizePhone } from './messaging.js';

const successful = new Set(['accepted', 'queued', 'sending', 'sent', 'delivered', 'read']);
const optedOut = row => String(row.notes || '').includes('Guest did not opt in to text messages.');
const mobile = value => /^\+\d{10,15}$/.test(normalizePhone(value)) ? normalizePhone(value) : '';

// A shared phone alone does not identify the booking. Verify the signed link
// from the previously sent statement before offering a corrected statement.
export function findPriorMonthlyText(messages, reservationId, readToken) {
  for (const message of messages) {
    if (!/November 2026/i.test(message.body || '')) continue;
    const token = String(message.body || '').match(/[?&]pay=([A-Za-z0-9_.%-]+)/)?.[1];
    if (!token) continue;
    let link;
    try { link = readToken(decodeURIComponent(token)); } catch { continue; }
    if (link && String(link.reservationId) === String(reservationId)
      && /(?:November|December) 2026/i.test(link.description || '')) return { message, link };
  }
  return null;
}

export async function loadElectricityCorrections(pool, readToken) {
  const candidates = (await pool.query(`SELECT c.id AS correction_id,c.old_usage_kwh,c.old_electric_charge,
    c.new_usage_kwh,c.new_electric_charge,r.*,cu.first_name,cu.last_name,cu.phone_number
    FROM monthly_meter_corrections c JOIN reservations r ON r.id=c.reservation_id JOIN customers cu ON cu.id=r.customer_id
    JOIN monthly_meter_readings m ON m.id=c.meter_id
    WHERE c.batch='october31-2026' AND c.old_previous_date='2026-10-01' AND c.reading_date='2026-11-30'
      AND c.old_usage_kwh IS DISTINCT FROM c.new_usage_kwh
      AND m.previous_reading=c.new_previous_reading AND m.usage_kwh=c.new_usage_kwh AND m.electric_charge=c.new_electric_charge
      AND m.reading=m.previous_reading+m.usage_kwh
      AND EXISTS(SELECT 1 FROM monthly_meter_readings baseline WHERE baseline.reservation_id=r.id
        AND baseline.reading_date='2026-10-31' AND baseline.reading=c.new_previous_reading)
      AND to_jsonb(r)->>'merged_into_reservation_id' IS NULL AND r.status IN ('active','pending')
    ORDER BY cu.last_name,cu.first_name`)).rows;
  if (!candidates.length) return { recipients: [], skipped: [] };
  const ids = candidates.map(row => row.id);
  const stays = (await pool.query(`SELECT st.reservation_id,s.site_number,s.river_category,st.arrival_date::text,st.leave_date::text
    FROM reservation_site_stays st JOIN rv_sites s ON s.id=st.site_id WHERE st.reservation_id=ANY($1::bigint[])`, [ids])).rows;
  const statements = await loadMonthlyBilling(pool, candidates, stays, '2026-11-30', '2026-11-30', '2026-12');
  const phones = [...new Set(candidates.map(row => mobile(row.phone_number)).filter(Boolean))];
  // Also respect an opt-out saved on another customer sharing the same number.
  const shared = (await pool.query(`SELECT cu.phone_number,r.notes FROM reservations r JOIN customers cu ON cu.id=r.customer_id
    WHERE right(regexp_replace(cu.phone_number,'[^0-9]','','g'),10)=ANY($1::text[])`, [phones.map(phone => phone.slice(-10))])).rows;
  const blocked = new Set(shared.filter(optedOut).map(row => normalizePhone(row.phone_number)));
  const messages = (await pool.query(`SELECT sid,to_number,body,status,message_at FROM text_messages
    WHERE direction LIKE 'outbound%' AND message_at>='2026-11-01'::date
      AND right(regexp_replace(to_number,'[^0-9]','','g'),10)=ANY($1::text[])
    ORDER BY message_at DESC,sid DESC`, [phones.map(phone => phone.slice(-10))])).rows;
  const recipients = [], skipped = [];
  for (const row of candidates) {
    const phone = mobile(row.phone_number);
    const name = `${row.first_name || ''} ${row.last_name || ''}`.trim();
    const statement = statements.get(String(row.id));
    const prior = findPriorMonthlyText(messages.filter(message => normalizePhone(message.to_number) === phone), row.id, readToken);
    let reason = '';
    if (!phone) reason = 'No valid mobile number';
    else if (optedOut(row) || blocked.has(phone)) reason = 'Guest opted out of texts';
    else if (!statement || statement.rent == null || statement.usage == null || !Number.isFinite(statement.total)) reason = 'Verify monthly statement';
    else if (!prior) reason = 'No previously sent November electricity statement';
    else if (successful.has(prior.message.status) && Number(prior.link.customAmount) === statement.total) {
      const electric = prior.message.body.match(/Electricity for November 2026\s*:?\s*\$([\d,.]+)/i);
      if (electric && Number(electric[1].replaceAll(',', '')) === statement.electricCharge) reason = 'Corrected statement already sent';
    }
    if (reason) { skipped.push({ reservationId: row.id, name, reason }); continue; }
    const sites = stays.filter(stay => String(stay.reservation_id) === String(row.id)
      && stay.arrival_date <= '2026-11-30' && stay.leave_date > '2026-11-30').map(stay => stay.site_number);
    recipients.push({ correctionId: row.correction_id, reservationId: row.id, name, sites,
      reservation: { id: row.id, first_name: row.first_name, last_name: row.last_name, phone_number: phone },
      oldUsage: Number(row.old_usage_kwh), usage: statement.usage, oldElectricCharge: Number(row.old_electric_charge),
      electricCharge: statement.electricCharge, total: statement.total, previousTextStatus: prior.message.status,
      previousTextAt: prior.message.message_at, paymentMonth: '2026-11' });
  }
  return { recipients, skipped };
}

export function registerElectricityCorrectionRoutes(app, { pool, readToken }) {
  app.get('/api/monthly/electricity-corrections', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try { res.json(await loadElectricityCorrections(pool, readToken)); }
    catch (error) { res.status(error.code === '42P01' ? 503 : 500).json({ message: error.code === '42P01'
      ? 'Run sql/2026-11-30_import_october_31_meter_corrections.sql before reviewing corrected texts.'
      : 'Unable to check corrected electricity texts. Please try again.' }); }
  });
}
