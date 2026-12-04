import { useRef, useState } from 'react';
import MonthlyMeterHistory from './MonthlyMeterHistory.jsx';

export default function MonthlyMetersPanel({ reservations, today, values, history, historyOpen,
  onChange, onSave, onToggleHistory, formatDate, request, onMeterEdited }) {
  const [saving, setSaving] = useState({});
  const pending = useRef(new Set());
  const rows = reservations.map(reservation => {
    const stays = reservation.siteStays || [];
    const current = stays.find(stay => stay.arrival_date <= today && stay.leave_date > today);
    const stay = current || stays.find(stay => stay.arrival_date > today) || stays.at(-1);
    return { reservation, stay, current: Boolean(current) };
  }).sort((left, right) => Number(right.current) - Number(left.current)
    || String(left.stay?.site_number || '').localeCompare(String(right.stay?.site_number || ''), undefined, { numeric: true }));

  async function save(event, reservation) {
    event.preventDefault();
    if (pending.current.has(reservation.id)) return;
    pending.current.add(reservation.id);
    setSaving(current => ({ ...current, [reservation.id]: true }));
    try { await onSave(reservation); }
    finally {
      pending.current.delete(reservation.id);
      setSaving(current => ({ ...current, [reservation.id]: false }));
    }
  }

  return <div className="monthly-meter-list">
    {rows.map(({ reservation, stay, current }) => {
      const id = reservation.id;
      const value = values[id] || {};
      const site = stay?.site_number || 'Not set';
      const readings = history[id];
      const lastReading = readings?.[0]?.reading ?? reservation.electricMeterReading;
      return <article key={id} className="monthly-meter-row" aria-label={`Electric meter for site ${site}`}>
        <div className="monthly-meter-site">
          <span className="monthly-site-tile" aria-hidden="true">{stay?.site_number ?? '—'}</span>
          <div>
            <h3>Site {site}</h3>
            <small>{reservation.first_name} {reservation.last_name}</small>
            <small>{!current ? `${stay?.arrival_date > today ? 'Upcoming' : 'Past stay'} · ${formatDate(stay?.arrival_date)}` :
              lastReading != null ? `Last reading: ${lastReading}` : 'No reading on file'}</small>
          </div>
        </div>
        <form className="monthly-meter-entry" onSubmit={event => save(event, reservation)} aria-busy={Boolean(saving[id])}>
          <label htmlFor={`meter-reading-${id}`}>New reading
            <input id={`meter-reading-${id}`} type="number" inputMode="decimal" min="0" step="any" required
              value={value.meter ?? ''} placeholder="Meter reading" disabled={saving[id]}
              onChange={event => onChange(id, 'meter', event.target.value)} />
          </label>
          <label htmlFor={`meter-date-${id}`}>Reading date
            <input id={`meter-date-${id}`} type="date" required max={today} value={value.meterDate ?? today} disabled={saving[id]}
              onChange={event => onChange(id, 'meterDate', event.target.value)} />
          </label>
          <button type="submit" className="primary-button" disabled={saving[id] || String(value.meter ?? '').trim() === ''}>
            {saving[id] ? 'Saving…' : 'Save reading'}
          </button>
        </form>
        <button type="button" className="ghost-button monthly-meter-history-toggle" aria-expanded={Boolean(historyOpen[id])}
          aria-controls={`meter-history-${id}`} onClick={() => onToggleHistory(reservation)}>
          {historyOpen[id] ? 'Hide history' : 'History'}
        </button>
        {historyOpen[id] ? <div id={`meter-history-${id}`} className="monthly-meter-history">
          <strong>Site {site} meter history</strong>
          <MonthlyMeterHistory reservation={reservation} readings={readings} today={today} request={request} onSaved={onMeterEdited} formatDate={formatDate} />
        </div> : null}
      </article>;
    })}
  </div>;
}
