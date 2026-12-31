import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent } from '@mui/material';
import Close from '@mui/icons-material/Close';
import ErrorOutlined from '@mui/icons-material/ErrorOutlined';
import { copyText, failedTextSummary, failedTextTitle } from './text-failures.js';
import './failed-text-alerts.css';

export default function FailedTextAlerts({ request, formatPhone }) {
  const [alerts, setAlerts] = useState([]);
  const [setup, setSetup] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState({});
  const version = useRef(0);

  const load = useCallback(async () => {
    const current = ++version.current;
    try {
      const result = await request('/messages/failures');
      if (current === version.current) { setAlerts(result.alerts); setSetup(''); }
    } catch (error) {
      // Keep showing known failures through a brief connection problem.
      if (current === version.current && error.data?.setup) setSetup(error.message);
    }
  }, [request]);

  useEffect(() => {
    load();
    const visible = () => { if (document.visibilityState === 'visible') load(); };
    const timer = window.setInterval(load, 60000);
    window.addEventListener('rvpark-messages-changed', load);
    document.addEventListener('visibilitychange', visible);
    return () => {
      version.current++;
      window.clearInterval(timer);
      window.removeEventListener('rvpark-messages-changed', load);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load]);

  async function dismiss(ids) {
    setBusy(true); setError('');
    try {
      const result = await request('/messages/failures/dismiss', { method: 'POST', body: JSON.stringify({ ids }) });
      version.current++;
      setAlerts(result.alerts);
      if (!result.alerts.length) setOpen(false);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }

  async function copy(id, field, text) {
    const message = await copyText(text);
    setCopied({ [`${id}-${field}`]: message });
  }

  if (setup && !alerts.length) return <>
    <div className="failed-texts-space" aria-hidden="true" />
    <div className="failed-texts-notice" role="status">{setup}</div>
  </>;
  if (!alerts.length) return null;
  return <>
    <div className="failed-texts-space" aria-hidden="true" />
    <div className="failed-texts-notice" role="alert">
      <ErrorOutlined aria-hidden="true" /><strong>{failedTextSummary(alerts)}</strong>
      <button type="button" onClick={() => setOpen(true)}>View</button>
    </div>
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm" aria-labelledby="failed-texts-title"
      slotProps={{ paper: { className: 'finance-workspace monthly-workspace monthly-payment-paper' } }}>
      <div className="monthly-dialog-title failed-texts-heading-bar">
        <div><h2 id="failed-texts-title">Texts that need attention</h2><p className="muted">Copy the message and send it from your phone, then dismiss it.</p></div>
        <button type="button" className="fin-button monthly-icon-button" aria-label="Close failed texts" onClick={() => setOpen(false)}><Close /></button>
      </div>
      <DialogContent className="monthly-dialog-content">
        {error ? <p className="message error" role="alert">{error}</p> : null}
        <ul className="failed-texts-list">{alerts.map(alert => <li key={alert.id}>
          <div className="failed-texts-heading"><strong>{alert.name || 'Guest not found for this number'}</strong>
            <span>{failedTextTitle(alert)} · {new Date(alert.failedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></div>
          <p>{alert.phone.startsWith('+1') ? formatPhone(alert.phone) : alert.phone || 'No phone number'}</p>
          <p className="failed-texts-reason">{alert.reason}</p>
          <p className="failed-texts-body">{alert.body || 'The message text was not saved.'}</p>
          <div className="button-row">
            <button type="button" className="primary-button" disabled={!alert.body} onClick={() => copy(alert.id, 'body', alert.body)}>Copy message</button>
            <button type="button" className="ghost-button" disabled={!alert.phone} onClick={() => copy(alert.id, 'phone', alert.phone)}>Copy number</button>
            <button type="button" className="ghost-button" disabled={busy} onClick={() => dismiss([alert.id])}>Dismiss</button>
          </div>
          {['body', 'phone'].map(field => copied[`${alert.id}-${field}`] ? <p key={field} role="status">{field === 'body' ? 'Message: ' : 'Number: '}{copied[`${alert.id}-${field}`]}</p> : null)}
        </li>)}</ul>
        {alerts.length > 1 ? <button type="button" className="ghost-button" disabled={busy} onClick={() => dismiss(alerts.map(alert => alert.id))}>Dismiss all {alerts.length}</button> : null}
      </DialogContent>
    </Dialog>
  </>;
}
