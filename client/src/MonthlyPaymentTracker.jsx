import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent } from '@mui/material';
import CalendarMonth from '@mui/icons-material/CalendarMonth';
import CheckCircleOutlined from '@mui/icons-material/CheckCircleOutlined';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import Close from '@mui/icons-material/Close';
import GroupOutlined from '@mui/icons-material/GroupOutlined';
import PaymentsOutlined from '@mui/icons-material/PaymentsOutlined';
import PendingActionsOutlined from '@mui/icons-material/PendingActionsOutlined';
import Refresh from '@mui/icons-material/Refresh';
import Search from '@mui/icons-material/Search';
import MonthlyPaymentsPanel from './MonthlyPaymentsPanel.jsx';
import { monthLabel } from './monthly-payments.js';
import { paymentMonthKey, trackerCell, trackerMonths } from './monthly-payment-tracker.js';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = value => currency.format(value);
const guestName = guest => [guest.first_name, guest.last_name].filter(Boolean).join(' ');
const siteLabel = guest => [...new Set((guest.siteStays || []).map(stay => stay.site_number).filter(Boolean))].join(', ');
const statusLabel = cell => cell.paid ? 'Paid' : cell.paymentCount ? 'Payment recorded' : 'Not marked';

function TrackerStatus({ cell }) {
  return <span className={`monthly-status ${cell.paid ? 'is-paid' : cell.paymentCount ? 'has-payment' : ''}`}>
    {cell.paid ? <CheckCircleOutlined aria-hidden="true" /> : null}{statusLabel(cell)}
  </span>;
}

export default function MonthlyPaymentTracker({ reservations, today, request, onPayment, onPreviewText, guestsLoading, active = true }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [view, setView] = useState('month');
  const [selected, setSelected] = useState(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const savingRef = useRef(false);
  const year = Number(month.slice(0, 4));

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    request(`/monthly/payment-tracker?year=${year}`).then(result => {
      if (!cancelled) setData({ ...result, year });
    }).catch(error => {
      if (!cancelled) setLoadError(error.message);
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [year, request, refresh, active]);

  const ready = data?.year === year && !guestsLoading;
  const canSave = ready && !loading && !loadError;
  const statuses = new Map((data?.statuses || []).map(row => [paymentMonthKey(row.reservationId, row.paymentMonth), row]));
  const payments = new Map((data?.payments || []).map(row => [paymentMonthKey(row.reservationId, row.paymentMonth), row]));
  const months = trackerMonths(year);
  const rows = reservations.map(guest => ({
    guest, cells: months.map(period => trackerCell(guest, period, statuses, payments))
  })).sort((a, b) => (a.guest.last_name || '').localeCompare(b.guest.last_name || '') || guestName(a.guest).localeCompare(guestName(b.guest)));
  const monthIndex = Number(month.slice(5)) - 1;
  const monthRows = rows.filter(row => row.cells[monthIndex].applicable);
  const paidCount = monthRows.filter(row => row.cells[monthIndex].paid).length;
  const recorded = monthRows.reduce((total, row) => total + row.cells[monthIndex].amount, 0);
  const query = search.trim().toLowerCase();
  const filteredRows = (view === 'month' ? monthRows : rows.filter(row => row.cells.some(cell => cell.applicable)))
    .filter(({ guest, cells }) => {
      const matchesSearch = `${guestName(guest)} #${guest.id} ${siteLabel(guest)}`.toLowerCase().includes(query)
        || (guest.siteStays || []).some(stay => `site ${stay.site_number}`.toLowerCase().includes(query));
      const cell = cells[monthIndex];
      return matchesSearch && (view === 'year' || filter === 'all' || (filter === 'paid' ? cell.paid : !cell.paid));
    });
  const guest = selected && reservations.find(row => String(row.id) === String(selected.id));
  const cell = guest && trackerCell(guest, selected.month, statuses, payments);

  function chooseMonth(id, period) {
    setSaveError('');
    setNotice('');
    setSelected({ id, month: period });
  }

  function changeMonth(value) {
    if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value) || value < '1900-01' || value > '9998-12') return;
    setMonth(value);
    setNotice('');
  }

  function stepPeriod(direction) {
    const delta = direction * (view === 'year' ? 12 : 1);
    changeMonth(new Date(Date.UTC(year, monthIndex + delta, 1)).toISOString().slice(0, 7));
  }

  async function markPaid() {
    if (savingRef.current || !canSave || !guest) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    setNotice('');
    try {
      const result = await request(`/reservations/${guest.id}/monthly-payment-status/${selected.month}`, {
        method: 'PUT', body: JSON.stringify({ paid: !cell.paid, expectedUpdatedAt: cell.updatedAt })
      });
      const key = paymentMonthKey(result.reservationId, result.paymentMonth);
      setData(current => ({ ...current, statuses: [...current.statuses.filter(row => paymentMonthKey(row.reservationId, row.paymentMonth) !== key), result] }));
      setNotice(`${guestName(guest)} · ${monthLabel(selected.month)} ${result.paid ? 'marked paid' : 'reopened'}.`);
    } catch (error) {
      setSaveError(error.message);
      if (error.status === 409) setRefresh(value => value + 1);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const metrics = [
    ['Guests for the month', monthRows.length, GroupOutlined],
    ['Marked paid', paidCount, CheckCircleOutlined],
    ['Not marked paid', monthRows.length - paidCount, PendingActionsOutlined],
    ['Payments recorded', money(recorded), PaymentsOutlined],
  ];
  const summary = ready && !loadError;

  return <section className="monthly-tracker" aria-label="Monthly payment tracker">
    {view === 'month' ? <div className="fin-metrics monthly-metrics" aria-label={`Payment summary for ${monthLabel(month)}`}>
      {metrics.map(([label, value, Icon], index) => <div className={`fin-metric ${index === 1 ? 'fin-metric-featured' : ''}`} key={label}>
        <span>{label}<Icon aria-hidden="true" /></span><strong>{summary ? value : '—'}</strong>
      </div>)}
    </div> : null}
    <div className="fin-panel monthly-list-panel">
      <div className="fin-section-title monthly-list-title">
        <div><h2>{view === 'month' ? monthLabel(month) : `${year} payment calendar`}</h2><p>Open a guest to record cash or check and confirm when the month is paid.</p></div>
        <div className="monthly-view-switch" role="group" aria-label="Payment tracker view">
          <button type="button" aria-pressed={view === 'month'} onClick={() => setView('month')}>Month</button>
          <button type="button" aria-pressed={view === 'year'} onClick={() => setView('year')}>Year</button>
        </div>
      </div>
      <div className="monthly-filters">
        <label className="fin-search"><Search aria-hidden="true" /><input type="search" aria-label="Find a guest or site" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a guest or site…" /></label>
        <div className="monthly-period">
          <button type="button" className="fin-button monthly-icon-button" aria-label={`Previous ${view}`} disabled={view === 'year' ? year <= 1900 : month <= '1900-01'} onClick={() => stepPeriod(-1)}><ChevronLeft /></button>
          <label><span className="sr-only">Payment month</span><input type="month" value={month} min="1900-01" max="9998-12" onChange={event => changeMonth(event.target.value)} /></label>
          <button type="button" className="fin-button monthly-icon-button" aria-label={`Next ${view}`} disabled={view === 'year' ? year >= 9998 : month >= '9998-12'} onClick={() => stepPeriod(1)}><ChevronRight /></button>
        </div>
        {view === 'month' ? <select aria-label="Payment status" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">All payment statuses</option><option value="paid">Marked paid</option><option value="unmarked">Not marked paid</option>
        </select> : null}
        <button type="button" className="fin-button" disabled={loading} onClick={() => setRefresh(value => value + 1)}><Refresh aria-hidden="true" /> Refresh</button>
      </div>
      {loadError ? <p className="message error" role="alert">{loadError}</p> : null}
      {notice && !selected ? <p className="message success" role="status">{notice}</p> : null}
      {!ready && (loading || guestsLoading) ? <p className="fin-empty" role="status">Loading payment tracker…</p> : null}
      {summary && !filteredRows.length ? <div className="fin-empty"><CalendarMonth className="fin-empty-icon" />
        <h3>No matching monthly guests</h3><p>Try another month, search, or payment status.</p>
      </div> : null}
      {summary && filteredRows.length && view === 'month' ? <div className="monthly-ledger">
        <div className="monthly-ledger-header" aria-hidden="true"><span>Guest / site</span><span>Payment status</span><span>Recorded</span></div>
        {filteredRows.map(({ guest, cells }) => {
          const entry = cells[monthIndex];
          return <button type="button" className="monthly-ledger-row" key={guest.id} onClick={() => chooseMonth(guest.id, month)}>
            <span className="monthly-ledger-guest"><span className="monthly-site-tile" aria-hidden="true">{siteLabel(guest).split(', ')[0] || '—'}</span>
              <span><strong>{guestName(guest)}</strong><small>{siteLabel(guest) ? `Site ${siteLabel(guest)} · ` : ''}#{guest.id}</small></span></span>
            <span><TrackerStatus cell={entry} /></span>
            <span className="monthly-ledger-amount" aria-label={entry.paymentCount ? `${money(entry.amount)} recorded` : 'No payment recorded'}>{entry.paymentCount ? money(entry.amount) : '—'}<ChevronRight aria-hidden="true" /></span>
          </button>;
        })}
      </div> : null}
      {summary && filteredRows.length && view === 'year' ? <div className="monthly-tracker-scroll" tabIndex={0} aria-label="Scrollable annual payment calendar">
        <table className="monthly-tracker-table" aria-label={`${year} payment calendar`}>
          <thead><tr><th scope="col">Guest / site</th>{months.map(period => <th scope="col" key={period} className={period === month ? 'monthly-current-column' : undefined}>{monthLabel(period).slice(0, 3)}</th>)}</tr></thead>
          <tbody>{filteredRows.map(({ guest, cells }) => <tr key={guest.id}>
            <th scope="row">{guestName(guest)}<small>{siteLabel(guest) ? `Site ${siteLabel(guest)} · ` : ''}#{guest.id}</small></th>
            {months.map((period, index) => {
              const entry = cells[index];
              return <td key={period}>{entry.applicable ? <button type="button"
                className={`monthly-tracker-cell ${entry.paid ? 'is-paid' : entry.paymentCount ? 'has-payment' : ''}`}
                aria-label={`${guestName(guest)}, ${monthLabel(period)}, ${statusLabel(entry)}`}
                onClick={() => chooseMonth(guest.id, period)}>
                {entry.paid ? '✓ Paid' : entry.paymentCount ? money(entry.amount) : 'Not marked'}
              </button> : '—'}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div> : null}
      {summary && filteredRows.length ? <p className="monthly-list-note">Recorded totals include payments assigned to the selected month. Staff confirm paid status after reviewing the full payment.</p> : null}
    </div>

    <Dialog open={Boolean(guest)} onClose={() => !saving && setSelected(null)} fullWidth maxWidth="sm"
      slotProps={{ paper: { className: 'finance-workspace monthly-workspace monthly-payment-paper' } }} aria-labelledby="monthly-payment-title">
      {guest ? <>
        <div className="monthly-dialog-title">
          <div><span className="fin-eyebrow">{monthLabel(selected.month)}{siteLabel(guest) ? ` · Site ${siteLabel(guest)}` : ''}</span><h2 id="monthly-payment-title">{guestName(guest)}</h2></div>
          <button type="button" className="fin-button monthly-icon-button" aria-label="Close payment details" disabled={saving} onClick={() => setSelected(null)}><Close /></button>
        </div>
        <DialogContent className="monthly-dialog-content">
          <div className="monthly-dialog-summary">
            <div><TrackerStatus cell={cell} /><p><strong>{money(cell.amount)}</strong> recorded for {monthLabel(selected.month)}</p></div>
            <button type="button" className={`fin-button ${cell.paid ? '' : 'fin-primary'}`} disabled={!canSave || saving} onClick={markPaid}>
              {saving ? 'Saving…' : cell.paid ? 'Reopen month' : 'Mark month paid'}
            </button>
          </div>
          {notice ? <p className="message success" role="status">{notice}</p> : null}
          {saveError || loadError ? <p className="message error" role="alert">{saveError || loadError}</p> : null}
          {loadError ? <button type="button" className="fin-button" onClick={() => setRefresh(value => value + 1)}>Retry refresh</button> : null}
          <MonthlyPaymentsPanel key={`${guest.id}-${selected.month}`} reservation={guest} amount="" today={today}
            initialMonth={selected.month} request={request} onPreviewText={onPreviewText}
            onPayment={reservation => { onPayment(reservation); setRefresh(value => value + 1); }} />
        </DialogContent>
      </> : null}
    </Dialog>
  </section>;
}
