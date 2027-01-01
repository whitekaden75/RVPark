import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from '@mui/material';
import { AI_BATCH, aiResult, aiStatus, closest, confirmItem, day, exceptionLabel, firstOpenView, matchViews, money, noReceiptReasons, progress, rowsForView } from './statement-matching.js';

const PAGE = 50;

function CategoryPicker({ value, categories, type, onChange, disabled }) {
  const wanted = ['income'].includes(type) ? 'income' : 'expense';
  const listed = categories.filter(row => row.category_type === wanted || row.category_type === 'other' || row.name === value);
  return <label className="match-category"><span>Category</span><select value={value || ''} disabled={disabled} onChange={event => onChange(event.target.value)}>
    <option value="">Choose…</option>{value && !listed.some(row => row.name === value) ? <option value={value}>{value}</option> : null}{listed.map(row => <option key={row.id} value={row.name}>{row.name}</option>)}
  </select></label>;
}

function UploadButton({ children, onFile, disabled, primary }) {
  return <label className={`fin-button ${primary ? 'fin-primary' : ''} ${disabled ? 'match-disabled' : ''}`}>{children}<input type="file" hidden accept="application/pdf,image/jpeg,image/png,image/webp" disabled={disabled} onChange={event => { const [file] = event.target.files; event.target.value = ''; if (file) onFile(file); }}/></label>;
}

export function Picker({ target, rows, empty, action, onPick, onView, disabled, multiple = false }) {
  const [search, setSearch] = useState(''), [picked, setPicked] = useState([]);
  const found = useMemo(() => closest(target, rows, search), [target, rows, search]);
  const total = picked.reduce((sum, id) => sum + Number(rows.find(row => row.id === id)?.amount || 0), 0);
  return <div className="match-picker">
    <input type="search" aria-label="Search" placeholder="Search by store, amount or file name" value={search} onChange={event => setSearch(event.target.value)}/>
    {found.length ? <ul>{found.slice(0, 8).map(row => <li key={row.id}>
      <span className="match-picker-name"><strong>{row.vendor || 'Unknown'}</strong><small>{day(row.date)}{row.filename ? ` · ${row.filename}` : ' · Entered by hand'}</small></span>
      <span className="match-amount">{money(row.amount, row.currency)}</span>
      {row.documentId && onView ? <button type="button" className="fin-text-button" onClick={() => onView(row)}>View</button> : null}
      {multiple ? <label className="match-check"><input type="checkbox" checked={picked.includes(row.id)} disabled={disabled} onChange={event => setPicked(list => event.target.checked ? [...list, row.id] : list.filter(id => id !== row.id))}/> Select</label>
        : <button type="button" className="fin-button" disabled={disabled} onClick={() => onPick([row.id])}>{action}</button>}
    </li>)}</ul> : <p className="fin-muted">{search ? 'Nothing matches that search.' : empty}</p>}
    {found.length > 8 ? <p className="fin-muted">Showing the 8 closest. Search to find others.</p> : null}
    {multiple && picked.length ? <div className="match-picker-total"><span>Selected {money(total, target.currency)} of {money(target.amount, target.currency)}{Math.abs(total - target.amount) >= 0.005 ? `. That is ${money(Math.abs(total - target.amount), target.currency)} ${total > target.amount ? 'more' : 'less'}.` : '. Exact match.'}</span><button type="button" className="fin-button fin-primary" disabled={disabled} onClick={() => onPick(picked)}>{picked.length === 1 ? action : `Use these ${picked.length}`}</button></div> : null}
  </div>;
}

function LineOptions({ line, receipts, category, saving, act, attach, onEdit, onView, onReimburse }) {
  const incoming = ['income', 'refund'].includes(line.type), transfer = line.type === 'transfer';
  const chosen = category === undefined ? {} : { category };
  return <div className="match-options">
    {!transfer ? <section><h4>{incoming ? 'Match to a refund or invoice' : 'Choose a receipt'}</h4>
      <Picker multiple target={line} rows={receipts} empty="No unmatched receipts. Upload one here." action="Use this one" disabled={saving} onView={onView} onPick={ids => act([{ action: 'receipt', lineId: line.id, receiptIds: ids, allowDifference: true, ...chosen }], 'Receipt matched.')}/>
      <UploadButton disabled={saving} onFile={file => attach(line, file, category)}>Upload a receipt</UploadButton></section> : null}
    <section><h4>{incoming || transfer ? 'What is this money?' : 'Something else?'}</h4><div className="fin-actions">
      {incoming || transfer ? <button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'income', lineId: line.id, ...(category ? { category } : {}) }], 'Recorded as income.')}>New income</button> : null}
      {incoming ? <button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'refund', lineId: line.id, ...chosen }], 'Recorded as a refund.')}>Refund from a store</button> : null}
      <button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'transfer', lineId: line.id }], 'Marked as a transfer.')}>Transfer between accounts</button>
      {!incoming ? <button type="button" className="fin-button" disabled={saving} onClick={() => onReimburse(line.entryId || line.id)}>Paid someone back</button> : null}
      {!incoming && !transfer ? noReceiptReasons.map(([reason, title]) => <button type="button" className="fin-button" key={reason} disabled={saving} onClick={() => act([{ action: 'no_receipt', lineId: line.id, reason, ...chosen }], 'Recorded without a receipt.')}>{title}</button>) : null}
      <button type="button" className="fin-text-button" disabled={saving} onClick={() => onEdit(line.entryId || line.id)}>Edit this line</button>
    </div></section>
  </div>;
}

function Evidence({ line, onView }) {
  const suggestion = line.suggestion, done = line.state === 'done';
  if (done || suggestion?.kind === 'approve') {
    if (line.stripe) return <><span className="match-label">Stripe deposit</span><strong>Already counted as guest payments</strong>{line.stripe.date ? <small>Sent {day(line.stripe.date)}</small> : null}</>;
    if (line.receipts.length) return <><span className="match-label">{line.receipts.some(row => row.paidBack) ? 'Paid back for' : 'Receipt'}</span>{line.receipts.map(row => <span className="match-receipt" key={row.id}><strong>{row.vendor || 'Receipt'}</strong><small>{day(row.date)} · {money(row.amount, row.currency)}{row.documentId ? <> · <button type="button" className="fin-text-button" onClick={() => onView(row)}>View</button></> : ' · Entered by hand'}</small></span>)}</>;
    return <><span className="match-label">{line.type === 'expense' ? 'No receipt' : line.type === 'transfer' ? 'Transfer' : line.type === 'income' ? 'Income' : line.type === 'refund' ? 'Refund' : 'Adjustment'}</span><strong>{line.type === 'expense' ? exceptionLabel(line.exception) : line.type === 'transfer' ? 'Not income or an expense' : line.category || 'No category'}</strong></>;
  }
  if (suggestion?.ai) return <><span className="match-label">Suggested by ChatGPT</span>{suggestion.receipts.map(row => <span className="match-receipt" key={row.id}><strong>{row.vendor || 'Unknown'} · {money(row.amount, row.currency)}</strong><small>{day(row.date)}{row.documentId ? <> · <button type="button" className="fin-text-button" onClick={() => onView(row)}>View receipt</button></> : ' · Entered by hand'}</small></span>)}
    <small>{suggestion.ai === 'likely' ? 'Likely match.' : 'Not certain.'} {suggestion.reason}</small>{suggestion.difference ? <small className="match-warning">Difference: {money(Math.abs(suggestion.difference), line.currency)}.</small> : null}</>;
  if (suggestion?.kind === 'receipt') return <><span className="match-label">Receipt</span><strong>{suggestion.vendor || 'Unknown'} · {money(suggestion.amount, suggestion.currency)}</strong><small>{day(suggestion.date)}{suggestion.documentId ? <> · <button type="button" className="fin-text-button" onClick={() => onView(suggestion)}>View receipt</button></> : ' · Entered by hand'}</small><small className={suggestion.difference ? 'match-warning' : ''}>{suggestion.reason}{suggestion.difference ? ` Difference: ${money(Math.abs(suggestion.difference), line.currency)}.` : ''}</small></>;
  if (suggestion?.kind === 'stripe') return <><span className="match-label">Stripe deposit</span><strong>Sent {day(suggestion.date)}</strong><small className={line.status === 'approved' ? 'match-warning' : ''}>{suggestion.reason}</small></>;
  if (suggestion) return <><span className="match-label">{suggestion.kind === 'transfer' ? 'Transfer' : 'Question'}</span><strong className="match-question">{suggestion.reason}</strong></>;
  return <><span className="match-label">Receipt</span><strong>None found</strong>{line.status === 'approved' ? <small>Already in your books. Only the receipt is missing.</small> : null}</>;
}

export default function MatchWorkspace({ board, error, loading, statement, setStatement, view, setView, apiRequest, categories, reload, onEdit, onView, onReimburse, history }) {
  const [saving, setSaving] = useState(false), [notice, setNotice] = useState(null), [open, setOpen] = useState(null), [limit, setLimit] = useState(PAGE);
  const [chosen, setChosen] = useState({}), [skipped, setSkipped] = useState([]), [picked, setPicked] = useState([]), [reason, setReason] = useState('');
  const [checking, setChecking] = useState(null), stopChecking = useRef(false), currentView = useRef(null);
  const busy = useRef(false);
  const current = view || firstOpenView(board);
  const rows = rowsForView(board, current);
  currentView.current = current;
  // Leaving this screen stops the check after the lines already sent.
  useEffect(() => { stopChecking.current = false; return () => { stopChecking.current = true; }; }, []);
  useEffect(() => { setOpen(null); setLimit(PAGE); setPicked([]); setReason(''); }, [current, statement]);
  if (!board) return <article className="fin-panel">{error ? <Alert severity="error">{error}</Alert> : <p className="fin-muted" role="status">Loading your statements…</p>}</article>;

  const categoryOf = line => Object.hasOwn(chosen, line.id) ? chosen[line.id] : line.suggestedCategory || '';
  // A bank fee has an obvious category, so use it unless one was picked.
  const hasFees = categories.some(row => row.name === 'Bank & Payment Fees');
  const reasonCategory = (line, why) => why === 'bank_fee' && hasFees && !Object.hasOwn(chosen, line.id) && ['', 'Other Expense'].includes(categoryOf(line)) ? 'Bank & Payment Fees' : categoryOf(line);
  const counts = Object.fromEntries(matchViews.map(([key]) => [key, key === 'done' ? board.doneCount : rowsForView(board, key).length]));
  const { total, done, left, percent } = statement ? (() => { const item = board.statements.find(row => row.id === statement); return progress(item); })() : progress(board.counts);
  const ready = current === 'sure' ? rows.filter(line => !skipped.includes(line.id)) : [];
  const selected = current === 'missing' ? rows.filter(line => picked.includes(line.id)) : [];
  const ai = aiStatus(current === 'missing' ? rows : [], selected.map(line => line.id));
  const availableReceipts = board.receipts.filter(row => row.state === 'open');
  const openLines = board.lines.filter(line => ['check', 'missing', 'sure'].includes(line.state) && !line.receipts.length && line.type !== 'transfer');

  async function save(work, success) {
    if (busy.current) return;
    busy.current = true; setSaving(true); setNotice(null);
    try { const result = await work(); setOpen(null); setPicked([]); await reload(); setNotice({ severity: 'success', text: success, ...result }); }
    catch (err) { await reload().catch(() => {}); setNotice({ severity: 'error', text: err.message }); }
    finally { busy.current = false; setSaving(false); }
  }
  const act = (items, success, canUndo = true) => save(async () => {
    let failed = [];
    for (let at = 0; at < items.length; at += 500) { const result = await apiRequest('/bookkeeping/matching/confirm', { method: 'POST', body: JSON.stringify({ items: items.slice(at, at + 500) }) }); failed = failed.concat(result.failed); }
    const lineIds = items.filter((item, index) => item.lineId && !failed.some(row => row.index === index)).map(item => item.lineId);
    return { undo: canUndo && items.length <= 500 ? lineIds : [], ...(failed.length ? { severity: 'warning', text: `${items.length - failed.length} saved. ${failed.length} could not be saved: ${failed[0].message}` } : {}) };
  }, success);
  const undo = lineIds => save(async () => { await apiRequest('/bookkeeping/matching/undo', { method: 'POST', body: JSON.stringify({ lineIds }) }); }, 'Undone.');
  const attach = (line, file, category) => save(async () => {
    const body = new FormData(); body.append('file', file); if (category) body.append('category', category);
    await apiRequest(`/bookkeeping/matching/${line.id}/receipt`, { method: 'POST', body }); return { undo: [line.id] };
  }, 'Receipt added.');
  async function checkWithAi(lines) {
    const ids = lines.map(line => line.id); let sent = 0, checked = 0, found = 0, problem = '';
    stopChecking.current = false; setNotice(null); setPicked([]); setChecking({ sent, total: ids.length });
    while (sent < ids.length && !stopChecking.current) {
      try { const result = await apiRequest('/bookkeeping/matching/ai-check', { method: 'POST', body: JSON.stringify({ lineIds: ids.slice(sent, sent + AI_BATCH) }) }); checked += result.checked; found += result.suggested; }
      catch (err) { problem = err.message; break; }
      sent = Math.min(sent + AI_BATCH, ids.length); setChecking({ sent, total: ids.length });
    }
    await reload().catch(() => {});
    setChecking(null);
    setNotice(problem ? { severity: 'error', text: `${problem}${checked ? ` ${aiResult(checked, found)}` : ''}` } : { severity: 'info', text: aiResult(checked, found) });
    if (found && currentView.current === 'missing') setView('check');
  }
  const setCategory = (id, value) => setChosen(list => ({ ...list, [id]: value }));
  const toggle = id => setOpen(value => value === id ? null : id);

  function lineActions(line) {
    const category = categoryOf(line), suggestion = line.suggestion;
    if (line.state === 'done') return <button type="button" className="fin-button" disabled={saving} onClick={() => undo([line.id])}>Undo</button>;
    if (suggestion?.kind === 'fix') return <button type="button" className="fin-button fin-primary" disabled={saving} onClick={() => onEdit(line.entryId || line.id)}>Fix this line</button>;
    const more = <button type="button" className="fin-button" aria-expanded={open === line.id} disabled={saving} onClick={() => toggle(line.id)}>{open === line.id ? 'Close' : line.state === 'missing' ? 'Choose a receipt' : 'Something else'}</button>;
    if (line.state === 'missing') return <><UploadButton primary disabled={saving} onFile={file => attach(line, file, category)}>Upload receipt</UploadButton>{more}
      <select className="match-reason" aria-label={`Reason ${line.vendor || 'this line'} has no receipt`} value="" disabled={saving} onChange={event => act([{ action: 'no_receipt', lineId: line.id, reason: event.target.value, category: reasonCategory(line, event.target.value) }], 'Recorded without a receipt.')}><option value="">No receipt because…</option>{noReceiptReasons.map(([value, title]) => <option value={value} key={value}>{title}</option>)}</select></>;
    if (suggestion?.kind === 'deposit') return <><button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'transfer', lineId: line.id }], 'Marked as already recorded, so it is not counted twice.')}>Guest payments already recorded</button><button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: line.type === 'refund' ? 'refund' : 'income', lineId: line.id, ...(category ? { category } : {}) }], line.type === 'refund' ? 'Recorded as a refund.' : 'Recorded as income.')}>{line.type === 'refund' ? 'Store refund' : 'New income'}</button>{more}</>;
    if (suggestion?.ai) return <><button type="button" className="fin-button fin-primary" disabled={saving} onClick={() => act([confirmItem(line, category)], 'Matched.')}>Yes, match</button><button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'dismiss_ai', lineId: line.id }], 'Moved back to No receipt.', false)}>Not a match</button></>;
    return <>{line.state === 'check' ? <button type="button" className="fin-button fin-primary" disabled={saving} onClick={() => act([confirmItem(line, category)], 'Matched.')}>Yes, match</button> : null}{more}</>;
  }

  return <>
    <article className="fin-panel match-panel" aria-busy={saving || loading}>
      <div className="fin-section-title"><div><h2>Match statements</h2><p>Every line on your bank and card statements needs a receipt or an answer.</p></div>
        <label className="match-scope"><span>Statement</span><select value={statement} disabled={saving} onChange={event => { setStatement(event.target.value); setView(null); }}><option value="">All statements</option>{board.statements.map(item => <option value={item.id} key={item.id}>{item.account}{item.start ? `, ${day(item.start)} to ${day(item.end)}` : ''} ({item.done}/{item.total})</option>)}</select></label></div>
      {!board.statements.length ? <div className="fin-empty"><h3>Start with a statement</h3><p>Upload a bank or credit-card statement. Each line will show up here with its receipt beside it.</p></div> : <>
        <div className="match-progress"><div role="progressbar" aria-label="Statement lines finished" aria-valuemin="0" aria-valuemax={total} aria-valuenow={done}><i style={{ width: `${percent}%` }}/></div><span>{left ? <><strong>{left}</strong> to go · {done} of {total} done</> : <><strong>All {total} lines done</strong></>}</span></div>
      </>}
      {board.statements.length || board.receipts.length ? <>
        <div className="match-views" role="group" aria-label="Choose a list">{matchViews.filter(([key]) => counts[key] || ['sure', 'check', 'missing', 'done'].includes(key)).map(([key, title]) => <button type="button" key={key} aria-pressed={current === key} disabled={saving} onClick={() => setView(key)}>{title}<span>{counts[key]}</span></button>)}</div>
        {error ? <Alert severity="warning" className="fin-alert">{error}</Alert> : null}
        {notice ? <Alert severity={notice.severity} className="fin-alert" onClose={() => setNotice(null)}>{notice.text}{notice.undo?.length ? <> <button type="button" className="fin-text-button" disabled={saving} onClick={() => undo(notice.undo)}>Undo{notice.undo.length > 1 ? ` all ${notice.undo.length}` : ''}</button></> : null}</Alert> : null}
        <p className="match-hint">{matchViews.find(([key]) => key === current)[2]}</p>
        {current === 'sure' && rows.length ? <div className="match-bulk"><button type="button" className="fin-button fin-primary" disabled={saving || !ready.length} onClick={() => act(ready.map(line => confirmItem(line, categoryOf(line))), `${ready.length} line${ready.length === 1 ? '' : 's'} confirmed.`)}>{saving ? 'Saving…' : `Confirm ${ready.length === rows.length ? 'all ' : ''}${ready.length}`}</button><button type="button" className="fin-text-button" disabled={saving} onClick={() => setSkipped(ready.length ? rows.map(line => line.id) : [])}>{ready.length ? 'Uncheck all' : 'Check all'}</button></div> : null}
        {current === 'missing' && rows.length && board.aiAvailable ? <div className="match-ai">
          {checking ? <><button type="button" className="fin-button" onClick={() => { stopChecking.current = true; setChecking(value => ({ ...value, stopping: true })); }} disabled={checking.stopping}>{checking.stopping ? 'Stopping…' : 'Stop'}</button><span role="status">ChatGPT is checking. {checking.sent} of {checking.total} lines so far. This can take a minute or two.</span></>
            : <><button type="button" className="fin-button" disabled={saving || !ai.ready.length} onClick={() => checkWithAi(ai.ready)}>Check {ai.ready.length ? `${ai.ready.length} ` : ''}with AI</button><span>{ai.hint}</span></>}
        </div> : null}
        {current === 'missing' && rows.length ? <div className="match-bulk"><button type="button" className="fin-text-button" disabled={saving} onClick={() => setPicked(selected.length ? [] : rows.map(line => line.id))}>{selected.length ? 'Uncheck all' : 'Check all'}</button>{selected.length ? <><select aria-label="Reason these have no receipt" value={reason} disabled={saving} onChange={event => setReason(event.target.value)}><option value="">Why no receipt?</option>{noReceiptReasons.map(([value, title]) => <option value={value} key={value}>{title}</option>)}</select><button type="button" className="fin-button fin-primary" disabled={saving || !reason} onClick={() => act(selected.map(line => ({ action: 'no_receipt', lineId: line.id, reason, category: reasonCategory(line, reason) })), `${selected.length} recorded without a receipt.`)}>Record {selected.length} without a receipt</button></> : <span className="fin-muted">Check several to answer them together.</span>}</div> : null}

        {rows.length ? <ul className={`match-list${current === 'sure' ? ' match-list-ready' : ''}`}>{rows.slice(0, limit).map(row => {
          if (current === 'duplicates') return <li className="match-row" key={`${row.isLine ? 'line' : 'receipt'}-${row.id}`}><div className="match-side"><span className="match-label">{row.isLine ? 'Statement line' : 'Receipt'}</span><strong>{row.vendor}</strong><small>{day(row.date)}</small></div><strong className="match-amount">{money(row.amount, row.currency)}</strong>
            <div className="match-side"><span className="match-label">Found in both files</span><small>{row.duplicateOf.filename || 'Entered by hand'}</small><small>{row.filename || 'Entered by hand'}{row.documentId ? <> · <button type="button" className="fin-text-button" onClick={() => onView(row)}>View</button></> : null}</small></div>
            <div className="match-actions"><button type="button" className="fin-button fin-primary" disabled={saving} onClick={() => act([{ action: 'duplicate', duplicateId: row.id, keeperId: row.duplicateOf.id }], 'Extra copy removed.')}>Remove the copy</button><button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'keep_both', duplicateId: row.id }], 'Kept both.')}>Both are real</button></div></li>;
          if (current === 'receipts') return <li className="match-row" key={row.id}><div className="match-side"><span className="match-label">{row.documentId ? 'Receipt' : 'Entered by hand'}</span><strong>{row.vendor || 'Unknown'}</strong><small>{day(row.date)}{row.documentId ? <> · <button type="button" className="fin-text-button" onClick={() => onView(row)}>View</button></> : null}</small></div><strong className="match-amount">{money(row.amount, row.currency)}</strong>
            <div className="match-side"><small>{row.status === 'approved' ? 'Already in your books. If it shows up on a statement later, we will suggest the match.' : 'Not in your books yet.'}</small><CategoryPicker value={categoryOf(row)} type={row.type} categories={categories} disabled={saving} onChange={value => setCategory(row.id, value)}/></div>
            <div className="match-actions"><button type="button" className="fin-button fin-primary" disabled={saving} onClick={() => act([{ action: 'cash_receipt', receiptId: row.id, reason: 'paid_cash', category: categoryOf(row) }], 'Recorded as paid in cash.')}>Paid in cash</button><button type="button" className="fin-button" aria-expanded={open === row.id} disabled={saving} onClick={() => toggle(row.id)}>{open === row.id ? 'Close' : 'Find its statement line'}</button><button type="button" className="fin-text-button" disabled={saving} onClick={() => onEdit(row.id)}>Edit</button></div>
            {open === row.id ? <div className="match-options"><section><h4>Choose the statement line</h4><Picker target={row} rows={openLines} empty="No open statement lines. Upload the statement that shows this payment." action="Match to this line" disabled={saving} onPick={([lineId]) => act([{ action: 'receipt', lineId, receiptIds: [row.id], allowDifference: true, category: categoryOf(row) }], 'Receipt matched.')}/></section><section><h4>Paid another way?</h4><button type="button" className="fin-button" disabled={saving} onClick={() => act([{ action: 'cash_receipt', receiptId: row.id, reason: 'other_account', category: categoryOf(row) }], 'Recorded.')}>Paid from an account we don’t upload</button>{row.type === 'expense' ? <> <button type="button" className="fin-button" disabled={saving} onClick={() => onReimburse(row.id)}>We paid someone back for it</button></> : null}</section></div> : null}</li>;
          const needsCategory = !['transfer', 'adjustment'].includes(row.type) && !['stripe', 'fix'].includes(row.suggestion?.kind) && row.state !== 'done';
          return <li className="match-row" key={row.id}>
            <div className="match-side match-statement">{current === 'sure' ? <input type="checkbox" aria-label={`Confirm ${row.vendor}`} checked={!skipped.includes(row.id)} disabled={saving} onChange={event => setSkipped(list => event.target.checked ? list.filter(id => id !== row.id) : [...list, row.id])}/> : current === 'missing' ? <input type="checkbox" aria-label={`Select ${row.vendor}`} checked={picked.includes(row.id)} disabled={saving} onChange={event => setPicked(list => event.target.checked ? [...list, row.id] : list.filter(id => id !== row.id))}/> : null}
              <div><span className="match-label">{row.documentType === 'credit_card_statement' ? 'Card statement' : 'Bank statement'}</span><strong>{row.vendor || 'No name'}</strong><small>{day(row.date)}{row.account ? ` · ${row.account}` : ''}</small></div></div>
            <strong className={`match-amount ${['income', 'refund'].includes(row.type) ? 'match-in' : ''}`}>{['income', 'refund'].includes(row.type) ? '+' : ''}{money(row.amount, row.currency)}</strong>
            <div className="match-side"><Evidence line={row} onView={onView}/>{needsCategory ? <CategoryPicker value={categoryOf(row)} type={row.type} categories={categories} disabled={saving} onChange={value => setCategory(row.id, value)}/> : null}</div>
            <div className="match-actions">{lineActions(row)}</div>
            {open === row.id && row.state !== 'done' ? <LineOptions line={row} receipts={availableReceipts} category={categoryOf(row) || undefined} saving={saving} act={act} attach={attach} onEdit={onEdit} onView={onView} onReimburse={onReimburse}/> : null}
          </li>;
        })}</ul> : <div className="fin-empty"><h3>{current === 'done' ? 'Nothing finished yet' : 'Nothing here'}</h3><p>{current === 'done' ? 'Lines move here as you confirm them.' : 'You’re caught up on this list.'}</p></div>}
        {rows.length > limit ? <button type="button" className="fin-button match-more" onClick={() => setLimit(value => value + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more</button> : null}
        {current === 'done' && !statement && board.doneCount > rows.length ? <p className="fin-muted">Showing the newest {rows.length}. Choose a statement above to see all of its lines.</p> : null}
      </> : null}
    </article>
    {history}
  </>;
}
