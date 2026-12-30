import { useEffect, useRef, useState } from 'react';
import { Alert } from '@mui/material';
import { fileSize } from './statement-matching.js';

const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0));
const actionLabels = { match: 'Fix in Match', documents: 'Open files', transactions: 'Open transactions', stripe: 'Get Stripe history', lodging: 'Open lodging tax' };

export default function TaxPackagePanel({ apiRequest, apiBaseUrl, period, preset, onPreset, onOpen, onSyncStripe, syncing, revision }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [starting, setStarting] = useState(''), [started, setStarted] = useState(false);
  const version = useRef(0);
  const query = `from=${period.from}&to=${period.to}`;
  useEffect(() => {
    const current = ++version.current; setError('');
    apiRequest(`/bookkeeping/tax-package/summary?${query}`).then(result => { if (current === version.current) setData(result); }).catch(err => { if (current === version.current) { setData(null); setError(err.message); } });
    return () => { version.current++; };
  }, [apiRequest, query, revision]);
  useEffect(() => { setStarted(false); }, [query]);
  async function download(kind) {
    setStarting(kind); setError('');
    try {
      // Check sign-in and storage first; the browser then handles the large download itself.
      const latest = await apiRequest(`/bookkeeping/tax-package/summary?${query}`);
      setData(latest);
      if (kind === 'zip' && latest.counts.bytes && !latest.storageReady) throw new Error('Receipt storage is not connected on the server. The Excel file still works.');
      const link = document.createElement('a'); link.href = `${apiBaseUrl}/bookkeeping/tax-package${kind === 'zip' ? '' : '/books'}?${query}`; link.rel = 'noopener';
      document.body.append(link); link.click(); link.remove(); setStarted(kind === 'zip');
    } catch (err) { setError(err.message); } finally { setStarting(''); }
  }
  const todo = data?.checks.filter(item => item.level === 'todo') || [], info = data?.checks.filter(item => item.level === 'info') || [];
  const row = item => <li key={item.key}><div><strong>{item.title}</strong><small>{item.detail}</small></div><button type="button" className="fin-button" disabled={item.action === 'stripe' && syncing} onClick={() => item.action === 'stripe' ? onSyncStripe() : onOpen(item.action)}>{item.action === 'stripe' && syncing ? 'Getting history…' : actionLabels[item.action]}</button></li>;
  return <article className="fin-panel fin-tax">
    <div className="fin-section-title"><div><h2>Tax package</h2><p>Everything your tax preparer needs in one ZIP file.</p></div><div className="match-views" role="group" aria-label="Tax year">{[['year', 'This year'], ['last_year', 'Last year']].map(([key, title]) => <button type="button" key={key} aria-pressed={preset === key} onClick={() => onPreset(key)}>{title}</button>)}</div></div>
    {error ? <Alert severity="error" className="fin-alert">{error}</Alert> : null}
    {data ? <>
      <dl className="fin-tax-totals"><div><dt>Income</dt><dd>{money(data.totals.income)}</dd></div><div><dt>Expenses</dt><dd>{money(data.totals.expenses)}</dd></div><div><dt>Net income</dt><dd>{money(data.totals.net)}</dd></div></dl>
      <div className="fin-tax-download"><div><strong>{data.counts.receipts} receipts, {data.counts.statements} statements{data.counts.taxDocuments ? `, ${data.counts.taxDocuments} tax forms` : ''} and an Excel workbook</strong><p>The workbook has profit and loss, totals by month, every expense, vendor totals and missing receipts.{data.counts.bytes > 20 * 1024 ** 2 ? ` At ${fileSize(data.counts.bytes)}, it is too big to email. Share it with Google Drive instead.` : ''}</p></div>
        <div className="fin-actions"><button type="button" className="fin-button fin-primary" disabled={!!starting} onClick={() => download('zip')}>{starting === 'zip' ? 'Starting…' : `Download tax package${data.counts.bytes ? ` (${fileSize(data.counts.bytes)})` : ''}`}</button><button type="button" className="fin-button" disabled={!!starting} onClick={() => download('books')}>{starting === 'books' ? 'Starting…' : 'Excel only'}</button></div></div>
      {started ? <Alert severity="success" className="fin-alert">Your download has started. Send the ZIP file to your tax preparer as it is.</Alert> : null}
      <h3>{todo.length ? 'Finish these first' : 'Ready to send'}</h3>
      {todo.length ? <><p className="fin-muted">You can still download now. Anything unfinished is listed for your tax preparer.</p><ul className="fin-checks">{todo.map(row)}</ul></> : <p className="fin-muted">Every statement line is finished for this period.</p>}
      {info.length ? <><h3>Worth a quick check</h3><ul className="fin-checks">{info.map(row)}</ul></> : null}
    </> : error ? null : <p className="fin-muted" role="status">Adding up your books…</p>}
  </article>;
}
