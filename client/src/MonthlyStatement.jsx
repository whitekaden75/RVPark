import { useEffect, useRef, useState } from 'react';
import { describeElectricity, loadMonthlyStatement, prepareMonthlyPaymentText } from './monthly-payments.js';

const guestName = guest => [guest.first_name, guest.last_name].filter(Boolean).join(' ') || 'this guest';

export function MonthlyStatementControls({ reservation, month, onMonth, amount, useCustomAmount = false, request, onPreviewText }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function preview() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError('');
    try {
      onPreviewText(await prepareMonthlyPaymentText({ reservation, amount, useCustomAmount,
        paymentMonth: month, request, baseUrl: window.location.origin }));
    } catch (error) { setError(error.message); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <div className="monthly-statement-bar" role="group" aria-label={`Rent statement for ${guestName(reservation)}`}>
    <div className="monthly-statement-controls">
      <label>Electricity month<input type="month" value={month} onChange={event => { setError(''); onMonth(event.target.value); }} /></label>
      <button type="button" className="ghost-button" disabled={busy || !reservation.phone_number || !month} onClick={preview}>
        {busy ? 'Preparing text…' : 'Preview statement text'}
      </button>
    </div>
    {!reservation.phone_number ? <p className="muted small-text">Add a phone number to this guest’s booking to text a statement.</p> : null}
    {error ? <p className="message error" role="alert">{error}</p> : null}
  </div>;
}

// Read-only: uses the same saved statement as the text, and never sends anything.
export function MonthlyElectricityUsage({ reservation, month, request, active }) {
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  const key = `${reservation.id}:${month}`;

  // reservation.monthlyStatement changes when bookings refresh, such as after a meter save.
  useEffect(() => {
    if (!active || !month) return;
    let cancelled = false;
    setResult(current => current?.key === key && !current.error ? current : null);
    loadMonthlyStatement({ reservationId: reservation.id, paymentMonth: month, request })
      .then(statement => { if (!cancelled) setResult({ key, statement }); })
      .catch(error => { if (!cancelled) setResult({ key, error: error.message }); });
    return () => { cancelled = true; };
  }, [active, key, month, reservation.id, reservation.monthlyStatement, request, retry]);

  const current = result?.key === key ? result : null;
  const usage = current?.statement ? describeElectricity(current.statement, month) : null;
  return <section className="monthly-electricity" aria-label={`Electricity used by ${guestName(reservation)}`} aria-live="polite">
    <h4>Monthly statement</h4>
    {!month ? <p className="muted">Choose an electricity month to see usage.</p>
      : current?.error ? <div className="message error" role="alert">
        <p>Could not load electricity: {current.error}</p>
        <button type="button" className="ghost-button" onClick={() => setRetry(value => value + 1)}>Try again</button>
      </div>
      : usage ? <>
        <p className="monthly-electricity-total"><span>{usage.title}</span><strong>{usage.value}</strong></p>
        {usage.details.map(line => <p key={line} className="muted small-text">{line}</p>)}
      </> : <p className="muted" role="status">Loading electricity…</p>}
  </section>;
}
