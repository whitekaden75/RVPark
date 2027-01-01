import { useEffect, useState } from 'react';
import { Alert } from '@mui/material';
import { Picker } from './MatchWorkspace.jsx';
import { day, money } from './statement-matching.js';

// Links a purchase someone made with their own money to the payment that paid them back,
// so the two entries count as one expense.
export default function ReimbursementPanel({ transactionId, apiRequest, busy, onLink }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [role, setRole] = useState('');
  useEffect(() => {
    let alive = true; setData(null); setError('');
    apiRequest(`/bookkeeping/reimbursements/${transactionId}`).then(result => { if (alive) { setData(result); setRole(result.role); } }).catch(err => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [apiRequest, transactionId]);
  if (error) return <Alert severity="warning">{error}</Alert>;
  if (!data) return <p className="fin-muted" role="status">Loading your entries…</p>;
  const { entry } = data, payment = role === 'payment';
  function link(ids) {
    const paid = payment ? entry.amount : data.payments.find(row => row.id === ids[0]).amount;
    const bought = payment ? data.purchases.filter(row => ids.includes(row.id)).reduce((sum, row) => sum + row.amount, 0) : entry.amount;
    if (Math.abs(paid - bought) >= 0.005 && !window.confirm(`The purchase is ${money(bought, entry.currency)} but the payment is ${money(paid, entry.currency)}. Link them anyway? Only the ${money(paid, entry.currency)} payment will count as an expense.`)) return;
    onLink(payment ? { lineId: entry.id, receiptIds: ids } : { lineId: ids[0], receiptIds: [entry.id] });
  }
  return <div className="fin-reimburse">
    <p><strong>{entry.vendor || 'Unknown'} · {money(entry.amount, entry.currency)}</strong><small>{day(entry.date)}{entry.filename ? ` · ${entry.filename}` : ' · Entered by hand'}</small></p>
    {data.roles.length > 1 ? <fieldset disabled={busy}><legend>What is this entry?</legend>
      <label><input type="radio" name="reimburse-role" checked={!payment} onChange={() => setRole('purchase')}/> The purchase, made with someone’s own money</label>
      <label><input type="radio" name="reimburse-role" checked={payment} onChange={() => setRole('payment')}/> The payment that paid them back</label>
    </fieldset> : null}
    <h3>{payment ? 'Which purchase did it pay back?' : 'Which payment paid them back?'}</h3>
    <Picker key={role} target={entry} rows={payment ? data.purchases : data.payments} multiple={payment} disabled={busy} onPick={link} action={payment ? 'Link this purchase' : 'Link this payment'}
      empty={payment ? 'No purchases to link. Upload the receipt or add the purchase first.' : 'No payments to link. Upload the statement or add the payment first.'}/>
    <p className="fin-muted">Only the payment counts as an expense, on the day it was paid. The purchase and its receipt stay attached to it. You can undo this under Match.</p>
  </div>;
}
