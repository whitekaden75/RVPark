// A rejected text can be sent another way at once. A lost connection cannot
// prove that, so staff are told to check before sending it twice.
export async function sendTextDraft({ request, to, body }) {
  try {
    const sent = await request('/messages', { method: 'POST', body: JSON.stringify({ to, body }) });
    if (['failed', 'undelivered'].includes(sent?.status)) return { sent: false, uncertain: false, message: sent.errorMessage || 'The texting service could not send it.' };
    return { sent: true, to: sent?.to, warning: sent?.storageWarning || '' };
  } catch (error) {
    const uncertain = !error.status || Boolean(error.data?.uncertain);
    return { sent: false, uncertain, message: error.status ? error.message : 'The connection was lost while sending.' };
  }
}

export async function copyText(text, clipboard = globalThis.navigator?.clipboard) {
  try { await clipboard.writeText(text); return 'Copied.'; }
  catch { return 'Could not copy automatically. Select the text and copy it.'; }
}

export function failedTextSummary(alerts) {
  if (alerts.length !== 1) return `${alerts.length} texts need attention`;
  const [alert] = alerts;
  return alert.state === 'uncertain' ? `Text to ${alert.name || 'a guest'} may not have sent` : `Text to ${alert.name || 'a guest'} didn’t send`;
}

export const failedTextTitle = alert => ({
  failed: 'Not sent', undelivered: 'Not delivered', uncertain: 'Not confirmed – check before resending'
}[alert.state] || 'Not sent');
