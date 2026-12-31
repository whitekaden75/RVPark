import { useRef, useState } from 'react';
import { prepareMonthlyPaymentText, roundToDollar } from './monthly-payments.js';

const money = value => Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export default function MonthlyElectricityCorrections({ request, onPreviewText }) {
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function review(recipient = null) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      // Recheck the sent-message history each time a draft is opened.
      const fresh = await request('/monthly/electricity-corrections');
      setResult(fresh);
      if (recipient) {
        const current = fresh.recipients.find(row => String(row.correctionId) === String(recipient.correctionId));
        if (!current) throw new Error('This booking no longer needs a corrected text. The list has been refreshed.');
        const draft = await prepareMonthlyPaymentText({ reservation: current.reservation, paymentMonth: current.paymentMonth,
          request, baseUrl: window.location.origin, correction: true });
        onPreviewText(draft);
      }
    } catch (error) { setError(error.message); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <section className="timeline-card" aria-label="Corrected November electricity texts">
    <div className="result-header"><h3>Correct November electricity texts</h3>
      <button type="button" className="ghost-button" disabled={busy} onClick={() => review()}>
        {busy ? 'Checking…' : result ? 'Refresh corrected text list' : 'Review corrected texts'}
      </button>
    </div>
    <p className="muted small-text">Checks previously sent statements that used October 1–November 30. Guests who already had an October 31 reading are skipped. Review each corrected message, then press Send.</p>
    {error ? <p className="message error" role="alert">{error}</p> : null}
    {result ? <>
      <p role="status">{result.recipients.length} {result.recipients.length === 1 ? 'guest needs' : 'guests need'} a corrected text.</p>
      {result.recipients.map(row => <article key={row.correctionId} className="timeline-card">
        <div className="result-header"><strong>{row.name}{row.sites.length ? ` · Site ${row.sites.join(', ')}` : ''}</strong>
          <button type="button" className="ghost-button" disabled={busy} onClick={() => review(row)}>Preview corrected text…</button></div>
        <p>November electricity: {money(row.oldElectricCharge)} → {money(row.electricCharge)} · {row.usage} kWh</p>
        <p className="muted small-text">Correct cash/check total: {money(roundToDollar(row.total))}. Previous text: {row.previousTextStatus}.</p>
      </article>)}
      {result.skipped.length ? <details><summary>Skipped bookings ({result.skipped.length})</summary>
        <ul>{result.skipped.map(row => <li key={row.reservationId}>{row.name}: {row.reason}</li>)}</ul>
      </details> : null}
    </> : null}
  </section>;
}
