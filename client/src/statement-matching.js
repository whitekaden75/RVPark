export const money = (value, currency = 'USD') => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(value || 0)); } catch { return `${currency} ${Number(value || 0).toFixed(2)}`; } };
export const day = value => value ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`)) : 'No date';

export const noReceiptReasons = [
  ['bank_fee', 'Bank or card fee'], ['autopay', 'Subscription or autopay'], ['covered', 'On another receipt'], ['lost', 'Lost the receipt'], ['other', 'Doesn’t need one'],
];
const settledReasons = { ...Object.fromEntries(noReceiptReasons), paid_cash: 'Paid in cash', other_account: 'Paid from another account' };
export const exceptionLabel = value => settledReasons[value] || 'No receipt needed';

export const matchViews = [
  ['sure', 'Ready', 'These look right. Check the list, then confirm them together.'],
  ['check', 'Needs a look', 'We need your answer on these.'],
  ['missing', 'No receipt', 'Add a receipt, or say why there isn’t one.'],
  ['duplicates', 'Possible copies', 'The same thing may have been uploaded twice.'],
  ['receipts', 'Extra receipts', 'These receipts don’t have a statement line yet.'],
  ['done', 'Done', 'Finished lines. You can undo any of them.'],
];

export function rowsForView(board, view) {
  if (!board) return [];
  if (view === 'duplicates') return [...board.lines.filter(line => line.state === 'duplicate').map(row => ({ ...row, isLine: true })), ...board.receipts.filter(row => row.state === 'duplicate')];
  // A receipt already suggested for a line is handled there.
  if (view === 'receipts') return board.receipts.filter(row => row.state === 'open' && !row.suggested);
  return board.lines.filter(line => line.state === view);
}

// Open on the first list that still has something to do.
export const firstOpenView = board => matchViews.map(([key]) => key).find(key => key !== 'done' && rowsForView(board, key).length) || 'done';

// What pressing the main button on a line sends to the server.
export function confirmItem(line, category) {
  const suggestion = line.suggestion;
  if (!suggestion) return null;
  const chosen = category === undefined ? {} : { category };
  if (suggestion.kind === 'receipt') return { action: 'receipt', lineId: line.id, receiptIds: suggestion.receiptIds || [suggestion.id], ...(suggestion.difference ? { allowDifference: true } : {}), ...chosen };
  if (suggestion.kind === 'stripe') return { action: 'stripe', lineId: line.id, stripeId: suggestion.id };
  if (suggestion.kind === 'transfer') return { action: 'transfer', lineId: line.id };
  if (suggestion.kind === 'approve') return { action: 'approve', lineId: line.id, ...chosen };
  return null;
}

const moneyIn = type => ['income', 'refund'].includes(type);
const days = (a, b) => a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / 86400000 : 9999;

// Closest amount first, then closest date.
export function closest(target, rows, search = '') {
  const query = search.trim().toLowerCase();
  return rows.filter(row => row.currency === target.currency && (row.type === target.type || (moneyIn(row.type) && moneyIn(target.type))))
    .filter(row => !query || `${row.vendor || ''} ${row.filename || ''} ${row.description || ''} ${Number(row.amount).toFixed(2)} ${row.date || ''}`.toLowerCase().includes(query))
    .map(row => ({ row, amount: Math.abs(Number(row.amount) - Number(target.amount)), days: days(row.date, target.date) }))
    .sort((a, b) => Number(a.amount >= 0.005) - Number(b.amount >= 0.005) || (a.amount < 0.005 ? a.days - b.days : a.amount + a.days / 10 - (b.amount + b.days / 10)))
    .map(item => item.row);
}

// The server checks this many lines per request, so progress shows and nothing times out.
export const AI_BATCH = 20;

// What the "Check with AI" box says about the lines on screen.
export function aiStatus(lines, picked = []) {
  const chosen = picked.length ? lines.filter(line => picked.includes(line.id)) : lines;
  const ready = chosen.filter(line => line.aiReceipts?.length);
  const hint = ready.length ? `ChatGPT compares ${ready.length === 1 ? 'this line' : 'these lines'} with your extra receipts. You confirm anything it finds.`
    : chosen.some(line => line.aiChecked) ? 'ChatGPT already checked these lines. Add more receipts to check again.'
      : 'No extra receipts are close enough to compare. Add more receipts first.';
  return { ready, hint };
}

export function aiResult(checked, found) {
  const lines = `${checked} line${checked === 1 ? '' : 's'}`;
  return found ? `ChatGPT checked ${lines} and found a possible receipt for ${found}. Say yes or no to each one in Needs a look.` : `ChatGPT checked ${lines} and found no receipts that fit.`;
}

export function progress(counts) {
  const total = Number(counts?.total || 0), done = Number(counts?.done || 0);
  return { total, done, left: total - done, percent: total ? Math.floor(done / total * 100) : 0 };
}

export function fileSize(bytes) {
  const size = Number(bytes || 0);
  return size >= 1024 ** 3 ? `${(size / 1024 ** 3).toFixed(1)} GB` : size >= 1024 ** 2 ? `${Math.round(size / 1024 ** 2)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

// Until tax season ends in April, the books people are finishing are last year's.
export const booksYear = date => Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) <= 4 ? 1 : 0);
