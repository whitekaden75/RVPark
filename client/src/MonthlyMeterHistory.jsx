import { useRef, useState } from 'react';
import { monthLabel } from './monthly-payments.js';

const money = value => Number(value || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export default function MonthlyMeterHistory({ reservation, readings, today, request, onSaved, formatDate }) {
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({});
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);

  function update(field, value) { setForm(current => ({ ...current, [field]: value })); setPreview(null); setError(''); }
  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const path = `/reservations/${reservation.id}/monthly-meter-readings/${editing}`;
      const result = await request(preview ? path : `${path}/preview`, {
        method: preview ? 'PUT' : 'POST', body: JSON.stringify({ ...form, ...(preview ? { previewToken: preview.token } : {}) })
      });
      if (preview) {
        setEditing(null); setPreview(null);
        onSaved(reservation, result.readings);
        setNotice('Meter history updated. Review the statement before preparing a new text.');
      } else setPreview(result);
    } catch (error) { setError(error.message); setPreview(null); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <div className="monthly-meter-history-content">
    {notice ? <p className="message success" role="status">{notice}</p> : null}
    {!readings ? <p className="muted small-text" role="status">Loading meter history…</p>
      : readings.length ? readings.map(reading => <div className="monthly-meter-history-item" key={reading.id}>
        <div className="monthly-meter-history-summary">
          <span>{formatDate(reading.reading_date)}</span><strong>{reading.reading}</strong>
          <span>{reading.usage_kwh == null ? 'Baseline; no usage calculated'
            : `${reading.previous_reading == null ? '' : `${reading.previous_reading} → `}${reading.reading}: ${reading.usage_kwh} kWh`}</span>
          <button type="button" className="ghost-button" disabled={busy} aria-expanded={String(editing) === String(reading.id)}
            onClick={() => { setEditing(reading.id); setForm({ reading: reading.reading, readingDate: reading.reading_date, note: reading.note || '' }); setPreview(null); setError(''); setNotice(''); }}>Edit reading</button>
        </div>
        {reading.note ? <p className="muted small-text">{reading.note}</p> : null}
        {String(editing) === String(reading.id) ? <form className="monthly-meter-edit-form" onSubmit={submit}>
          <fieldset disabled={busy} className="monthly-settings-grid">
            <label>Corrected reading<input type="number" min="0" step="any" required value={form.reading} onChange={event => update('reading', event.target.value)} /></label>
            <label>Reading date<input type="date" max={today} required value={form.readingDate} onChange={event => update('readingDate', event.target.value)} /></label>
            <label>Note (optional)<input maxLength={500} value={form.note} onChange={event => update('note', event.target.value)} /></label>
          </fieldset>
          {error ? <p className="message error" role="alert">{error}</p> : null}
          {preview ? <div className="monthly-meter-edit-review" aria-live="polite">
            <h4>Review recalculated usage</h4>
            {preview.changes.length ? <>
              {preview.changes.map(change => <p key={change.after.id}>{formatDate(change.after.reading_date)}: reading {change.before.reading} → {change.after.reading}; usage {change.before.usage_kwh ?? 'baseline'} → {change.after.usage_kwh == null ? 'baseline' : `${change.after.usage_kwh} kWh`}</p>)}
              {preview.affectedMonths.map(month => <p key={month.month}><strong>{monthLabel(month.month)}</strong>: {month.before.usage ?? 'No'} → {month.after.usage ?? 'no'} kWh; electricity {money(month.before.electricCharge)} → {money(month.after.electricCharge)}</p>)}
              <p className="muted small-text">Monthly totals include all readings and apply the seasonal allowance once per month. Existing payments and sent statements stay as recorded. Prepare a new statement if needed.</p>
            </> : <p>No changes to save.</p>}
          </div> : null}
          <div className="button-row">
            <button type="submit" className="primary-button" disabled={busy || Boolean(preview && !preview.changes.length)}>{busy ? 'Working…' : preview ? 'Save corrected reading' : 'Review changes'}</button>
            <button type="button" className="ghost-button" disabled={busy} onClick={() => { setEditing(null); setPreview(null); }}>Cancel edit</button>
          </div>
        </form> : null}
      </div>) : <p className="muted small-text">No saved meter readings.</p>}
  </div>;
}
