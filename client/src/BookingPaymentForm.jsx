import { useRef, useState } from 'react';

const money = value => Number(value || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const methods = [['link', 'Payment link'], ['cash', 'Cash'], ['check', 'Check'], ['terminal', 'Terminal'], ['phone', 'Phone']];

export default function BookingPaymentForm({
  amount, onAmountChange, onGenerateLink, onRecord, onTerminal,
  reader, busy = false, terminalPending = false, terminalControls, savedMethods, children,
}) {
  const [method, setMethod] = useState('link');
  const [checkNumber, setCheckNumber] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const card = method === 'terminal' || method === 'phone';
  const valid = Number.isFinite(Number(amount)) && Number(amount) > 0 && Math.round(Number(amount) * 100) > 0;
  const unavailable = card && (reader?.status !== 'online' || terminalPending || (method === 'phone' && !reader?.motoEnabled));
  const locked = busy || submitting;
  const label = method === 'link' ? 'Create payment link'
    : method === 'cash' || method === 'check' ? `Record ${money(amount)} ${method}`
      : method === 'phone' ? `Charge ${money(amount)} over phone` : `Charge ${money(amount)} on terminal`;

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current || locked || !valid || unavailable || (method === 'check' && !checkNumber.trim())) return;
    inFlight.current = true; setSubmitting(true); setError('');
    try {
      if (method === 'link') await onGenerateLink(amount, description);
      else if (card) await onTerminal(amount, method === 'phone');
      else {
        await onRecord(amount, method, checkNumber.trim());
        setCheckNumber('');
      }
    } catch (error) {
      setError(error.message);
    } finally { inFlight.current = false; setSubmitting(false); }
  }

  return <section className="timeline-card payment-edit-card booking-payment-form" aria-label="Collect a payment">
    <h4>Collect a payment</h4>
    <p className="muted">Enter the exact amount to collect, then choose how the guest will pay.</p>
    <form onSubmit={submit}>
      <label className="payment-amount-field">
        Payment amount
        <div className="currency-input">
          <span aria-hidden="true">$</span>
          <input type="number" inputMode="decimal" min="0.01" step="0.01" required
            value={amount} disabled={locked} placeholder="0.00"
            onChange={event => { onAmountChange(event.target.value); setError(''); }}
            onWheel={event => event.currentTarget.blur()} />
        </div>
      </label>
      <fieldset className="booking-payment-methods" disabled={locked}>
        <legend>Payment method</legend>
        <div>{methods.map(([value, title]) => <label key={value} className={method === value ? 'selected' : ''}>
          <input type="radio" name="booking-payment-method" value={value} checked={method === value}
            onChange={() => { setMethod(value); setError(''); }} />{title}
        </label>)}</div>
      </fieldset>
      {method === 'link' ? <>
        <label>Payment note <span className="optional-label">optional</span>
          <input value={description} maxLength={200} disabled={locked} placeholder="For example: rest of December"
            onChange={event => setDescription(event.target.value)} />
        </label>
        <p className="payment-method-help">The guest can pay this amount by bank or card. Create the link, then copy it or open a text draft.</p>
      </> : null}
      {method === 'check' ? <label>Check number
        <input value={checkNumber} maxLength={50} required disabled={locked} onChange={event => setCheckNumber(event.target.value)} />
      </label> : null}
      {method === 'cash' || method === 'check' ? <p className="payment-method-help">Record money already received.</p> : null}
      {card ? <p className="payment-method-help">{method === 'phone'
        ? reader?.motoEnabled ? 'Enter the card details securely on the Stripe reader.' : 'Phone payments require MOTO to be enabled on the server.'
        : 'The guest taps, inserts, or swipes their card on the office reader.'}</p> : null}
      <button type="submit" className="primary-button" disabled={locked || !valid || unavailable || (method === 'check' && !checkNumber.trim())}>
        {locked ? method === 'link' ? 'Creating payment link…' : card ? 'Sending to reader…' : 'Recording…' : label}
      </button>
    </form>
    {card || terminalPending ? terminalControls : null}
    {method === 'link' ? children : null}
    {savedMethods ? <details className="booking-saved-methods"><summary>Use a remembered card or bank account</summary>{savedMethods}</details> : null}
    {error ? <div className="message error" role="alert">{error}</div> : null}
  </section>;
}
