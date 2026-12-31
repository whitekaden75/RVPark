import { useRef, useState } from 'react';
import { Dialog, DialogContent } from '@mui/material';
import Close from '@mui/icons-material/Close';
import { copyText, sendTextDraft } from './text-failures.js';

export default function MonthlyTextDialog({ draft, request, formatPhone, onClose, onSent }) {
  const [to, setTo] = useState(() => formatPhone(draft.to));
  const [body, setBody] = useState(draft.body);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState(null);
  const [copied, setCopied] = useState('');
  const inFlight = useRef(false);
  const name = draft.name || 'guest';

  async function send(event) {
    event.preventDefault();
    if (inFlight.current || !to.trim() || !body.trim()) return;
    inFlight.current = true;
    setSending(true); setFailure(null); setCopied('');
    const result = await sendTextDraft({ request, to, body });
    inFlight.current = false;
    setSending(false);
    if (result.sent) onSent({ warning: result.warning,
      message: result.warning || `Text sent to ${name} at ${formatPhone(result.to || to)}. You’ll see an alert here if it can’t be delivered.` });
    else setFailure(result);
  }

  return <Dialog open onClose={() => !sending && onClose()} fullWidth maxWidth="sm" aria-labelledby="monthly-text-title"
    slotProps={{ paper: { className: 'finance-workspace monthly-workspace monthly-payment-paper' } }}>
    <div className="monthly-dialog-title">
      <div><span className="fin-eyebrow">Review before sending</span><h2 id="monthly-text-title">Text {name}</h2></div>
      <button type="button" className="fin-button monthly-icon-button" aria-label="Close without sending" disabled={sending} onClick={onClose}><Close /></button>
    </div>
    <DialogContent className="monthly-dialog-content">
      <form className="monthly-text-form" onSubmit={send}>
        <label>Mobile number<input type="tel" inputMode="tel" autoComplete="off" required value={to} disabled={sending}
          onChange={event => setTo(formatPhone(event.target.value))} /></label>
        <label>Message<textarea rows={11} maxLength={1500} required value={body} disabled={sending} onChange={event => setBody(event.target.value)} /></label>
        <p className="muted small-text">{body.length} / 1,500 characters · STOP and HELP instructions are added automatically.</p>
        {failure ? <div className="message error" role="alert">
          <strong>{failure.uncertain ? 'We’re not sure this text was sent.' : 'This text was not sent.'}</strong>
          <p>{failure.message}</p>
          <p>{failure.uncertain ? 'Check with the guest first. If they didn’t get it, copy the message and send it from your phone.'
            : 'You can copy the message and send it from your phone.'}</p>
          <button type="button" className="ghost-button" onClick={async () => setCopied(await copyText(body))}>Copy message</button>
          {copied ? <span role="status"> {copied}</span> : null}
        </div> : null}
        <div className="button-row">
          <button type="submit" className="primary-button" disabled={sending || !to.trim() || !body.trim()}>
            {sending ? 'Sending…' : failure ? 'Try sending again' : 'Send text message'}
          </button>
          <button type="button" className="ghost-button" disabled={sending} onClick={onClose}>{failure ? 'Close' : 'Cancel'}</button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
