import { bookkeepingRoutes } from './bookkeeping-http.js';
import { AI_BATCH, aiAvailable, checkWithChatGpt } from './bookkeeping-ai-match.js';
import { brief, buildMatchBoard, isReceiptRow, isStatementRow, statementCoverage } from './bookkeeping-matching.js';

export const MATCHING_MIGRATION = 'sql/2026-12-30_bookkeeping_statement_matching.sql';
const fail = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const cents = value => Math.round(Number(value || 0) * 100);
const code = row => String(row.currency || 'USD').trim().toUpperCase();
const validId = value => /^[1-9]\d{0,17}$/.test(String(value ?? ''));
const active = row => !['void', 'rejected'].includes(row.status);
const liveMode = () => !String(process.env.STRIPE_SECRET_KEY || '').includes('_test_');
export const receiptExceptions = { bank_fee: 'Bank or card fee', autopay: 'Subscription or autopay', lost: 'Receipt lost', covered: 'On another receipt', other: 'No receipt needed', paid_cash: 'Paid in cash', other_account: 'Paid from another account' };

export async function matchingReady(db) {
  const result = await db.query(`SELECT count(*)::integer AS found FROM information_schema.columns WHERE table_schema=ANY(current_schemas(false)) AND
    ((table_name='bookkeeping_transactions' AND column_name IN ('receipt_exception','money_direction','duplicate_reviewed','ai_match')) OR (table_name='bookkeeping_consolidations' AND column_name='previous_values'))`);
  return result.rows[0]?.found === 5;
}

const rowQuery = where => `SELECT t.*,t.transaction_date::text AS transaction_date,d.document_type,d.original_filename AS source_filename
  FROM bookkeeping_transactions t LEFT JOIN bookkeeping_documents d ON d.id=t.document_id ${where}`;

export async function loadMatchData(client, livemode = liveMode()) {
  const rows = await client.query(rowQuery('ORDER BY t.id'));
  const links = await client.query('SELECT * FROM bookkeeping_consolidations ORDER BY id');
  const payouts = await client.query(`SELECT id,occurred_at,available_at,currency,amount_cents FROM bookkeeping_stripe_activity
    WHERE livemode=$1 AND reporting_category='payout' ORDER BY occurred_at,id`, [livemode]);
  const documents = await client.query('SELECT id,original_filename,document_type,processing_status,metadata FROM bookkeeping_documents ORDER BY id');
  return { rows: rows.rows, links: links.rows, payouts: payouts.rows, documents: documents.rows };
}

async function lockRow(client, id) {
  // Lock first, then read the source file: an outer join cannot be locked directly.
  const locked = await client.query('SELECT id FROM bookkeeping_transactions WHERE id=$1 FOR UPDATE', [id]);
  if (!locked.rowCount) throw fail('This entry no longer exists. Refresh and try again.', 404);
  return (await client.query(rowQuery('WHERE t.id=$1'), [id])).rows[0];
}

// A statement line may already be folded into the receipt that counts in the books.
async function lockEntry(client, lineId) {
  let row = await lockRow(client, lineId);
  for (let depth = 0; !active(row) && depth < 10; depth++) {
    const link = await client.query('SELECT keeper_transaction_id FROM bookkeeping_consolidations WHERE duplicate_transaction_id=$1', [row.id]);
    if (!link.rows[0]?.keeper_transaction_id) throw fail('This line was already changed. Refresh and try again.');
    row = await lockRow(client, link.rows[0].keeper_transaction_id);
  }
  if (!active(row)) throw fail('This line was already changed. Refresh and try again.');
  return row;
}

async function isProtected(client, id) {
  const result = await client.query(`SELECT 1 FROM bookkeeping_consolidations WHERE keeper_transaction_id=$1
    UNION ALL SELECT 1 FROM bookkeeping_bills WHERE paid_transaction_id=$1 AND status='paid' LIMIT 1`, [id]);
  return result.rowCount > 0;
}

const valuesOf = row => ({ status: row.status, category: row.category, transaction_type: row.transaction_type, receipt_exception: row.receipt_exception });

async function refreshDocument(client, documentId) {
  if (documentId == null) return;
  await client.query(`UPDATE bookkeeping_documents d SET processing_status=CASE WHEN EXISTS
      (SELECT 1 FROM bookkeeping_transactions t WHERE t.document_id=d.id AND t.status='pending') THEN 'needs_review' ELSE 'approved' END
    WHERE d.id=$1 AND d.processing_status IN ('needs_review','approved')`, [documentId]);
}

async function approve(client, entry, { category, type, exception, adminUserId }) {
  if (!entry.transaction_date || !entry.vendor?.trim()) throw fail('Add the date and name to this line first.', 400);
  const nextType = type || entry.transaction_type;
  const nextCategory = category === undefined ? entry.category : category || null;
  // Bank transfers are not income or expenses, so they never need a category.
  await client.query(`UPDATE bookkeeping_transactions SET status='approved',transaction_type=$2,category=$3,receipt_exception=$4,
      approved_by_admin_user_id=CASE WHEN status='approved' THEN approved_by_admin_user_id ELSE $5::bigint END,
      approved_at=CASE WHEN status='approved' THEN approved_at ELSE now() END WHERE id=$1`,
  [entry.id, nextType, nextType === 'transfer' ? null : nextCategory, exception === undefined ? entry.receipt_exception : exception, adminUserId]);
  await refreshDocument(client, entry.document_id);
}

async function link(client, { duplicate, keeper, stripeId, reason, previous, previousStatus, adminUserId }) {
  await client.query(`INSERT INTO bookkeeping_consolidations (duplicate_transaction_id,keeper_transaction_id,stripe_activity_id,previous_status,reason,created_by_admin_user_id,previous_values)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [duplicate.id, keeper?.id ?? null, stripeId ?? null, previousStatus || duplicate.status, reason, adminUserId, JSON.stringify(previous)]);
  await client.query("UPDATE bookkeeping_transactions SET status='void' WHERE id=$1", [duplicate.id]);
  await refreshDocument(client, duplicate.document_id);
}

// Money that left the business account, so it can pay someone back. Banks often list these as transfers.
const canReimburse = row => row.transaction_type === 'expense' || (row.transaction_type === 'transfer' && row.money_direction !== 'in');
const isReimbursement = link => link.previous_values?.kind === 'reimbursement';

// With "reimbursement", the entry is the payment that paid someone back and the
// receipts are what they bought with their own money. The payment may be typed by hand.
async function matchReceipts(client, item, adminUserId, reimbursement = false) {
  const ids = [...new Set((item.receiptIds || []).map(String))];
  if (!ids.length || ids.length > 20 || !ids.every(validId)) throw fail('Choose a receipt for this line.', 400);
  const entry = await lockEntry(client, item.lineId);
  if (reimbursement && !canReimburse(entry)) throw fail('Choose the payment that left your account.', 400);
  const receipts = [];
  for (const id of ids.sort((a, b) => Number(a) - Number(b))) {
    const row = await lockRow(client, id);
    if (!active(row) || String(row.id) === String(entry.id)) throw fail('That receipt was already used. Refresh and try again.');
    if (!isReceiptRow(row)) throw fail('Choose a receipt or invoice, not another statement line.', 400);
    if (code(row) !== code(entry)) throw fail('The receipt and statement use different currencies.', 400);
    const direction = type => ['income', 'refund'].includes(type) ? 'in' : type;
    if (reimbursement) {
      if (row.transaction_type !== 'expense') throw fail('Only an expense can be paid back.', 400);
      const paid = await client.query(`SELECT c.previous_values,d.document_type FROM bookkeeping_consolidations c JOIN bookkeeping_transactions t ON t.id=c.duplicate_transaction_id
        LEFT JOIN bookkeeping_documents d ON d.id=t.document_id WHERE c.keeper_transaction_id=$1`, [row.id]);
      if (paid.rows.some(other => isStatementRow(other) || isReimbursement(other))) throw fail('That purchase is already matched to a payment. Undo that first.');
    } else if (direction(row.transaction_type) !== direction(entry.transaction_type)) throw fail(`The statement line is ${entry.transaction_type}, but the receipt is ${row.transaction_type}. Edit one of them first.`, 400);
    receipts.push(row);
  }
  const existing = await client.query('SELECT previous_values FROM bookkeeping_consolidations WHERE keeper_transaction_id=$1 ORDER BY id LIMIT 1', [entry.id]);
  const total = receipts.reduce((sum, row) => sum + cents(row.total), 0), difference = cents(entry.total) - total;
  if (difference && !existing.rowCount && item.allowDifference !== true) throw fail('The amounts are different. Review this match before confirming it.');
  const type = reimbursement ? 'expense' : receipts.every(row => row.transaction_type === 'refund') ? 'refund' : entry.transaction_type;
  const receiptCategory = receipts.find(row => row.category)?.category;
  // What was bought decides the category. "Zelle to Sam" says nothing about it.
  const category = item.category === undefined ? (reimbursement ? receiptCategory || entry.category : entry.category || receiptCategory) : item.category;
  const kind = reimbursement ? { kind: 'reimbursement' } : {};
  const guarded = [];
  for (const row of receipts) if (await isProtected(client, row.id)) guarded.push(row);
  if (guarded.length) {
    // A receipt that already paid a bill has to stay; fold the statement line into it.
    const receipt = receipts[0];
    if (receipts.length > 1 || difference || !(reimbursement || isStatementRow(entry)) || await isProtected(client, entry.id)) throw fail('This receipt is linked to a paid bill or another entry. Unlink it first, then match it here.');
    const previous = { ...kind, keeper: valuesOf(receipt), duplicate: valuesOf(entry) };
    await approve(client, receipt, { category, exception: null, adminUserId });
    await link(client, { duplicate: entry, keeper: receipt, reason: reimbursement ? 'Reimbursement matched to the purchase' : 'Statement line matched to its receipt', previous, adminUserId });
    return;
  }
  // The bank's amount and date are what actually happened, so the statement line stays.
  const keeper = existing.rows[0]?.previous_values?.keeper || valuesOf(entry);
  await approve(client, entry, { category, type: type === entry.transaction_type ? undefined : type, exception: null, adminUserId });
  for (const row of receipts) await link(client, { duplicate: row, keeper: entry, reason: reimbursement ? 'Purchase matched to its reimbursement' : difference ? `Receipt matched; bank amount differs by ${(Math.abs(difference) / 100).toFixed(2)}` : 'Receipt matched to its statement line', previous: { ...kind, keeper, duplicate: valuesOf(row) }, adminUserId });
}

async function applyItem(client, item, adminUserId, livemode) {
  if (!item || typeof item !== 'object') throw fail('Choose a line to update.', 400);
  const target = item.action === 'cash_receipt' ? item.receiptId : ['duplicate', 'keep_both'].includes(item.action) ? item.duplicateId : item.lineId;
  if (!validId(target)) throw fail('Choose a line to update.', 400);
  if (item.category != null && (typeof item.category !== 'string' || item.category.length > 100)) throw fail('Choose a category from your list.', 400);
  const category = Object.hasOwn(item, 'category') ? item.category : undefined;
  if (item.action === 'receipt') return matchReceipts(client, item, adminUserId);
  if (item.action === 'reimbursement') return matchReceipts(client, item, adminUserId, true);
  if (item.action === 'approve') return approve(client, await lockEntry(client, item.lineId), { category, adminUserId });
  if (item.action === 'transfer') return approve(client, await lockEntry(client, item.lineId), { type: 'transfer', category: null, adminUserId });
  if (item.action === 'income' || item.action === 'refund') {
    const entry = await lockEntry(client, item.lineId);
    if (entry.money_direction === 'out') throw fail('This line took money out of the account. Edit it if that is wrong.', 400);
    return approve(client, entry, { type: item.action, category, adminUserId });
  }
  if (item.action === 'no_receipt') {
    if (!Object.hasOwn(receiptExceptions, item.reason)) throw fail('Choose why there is no receipt.', 400);
    return approve(client, await lockEntry(client, item.lineId), { category, exception: item.reason, adminUserId });
  }
  if (item.action === 'cash_receipt') {
    if (!['paid_cash', 'other_account'].includes(item.reason)) throw fail('Choose how this receipt was paid.', 400);
    const receipt = await lockRow(client, item.receiptId);
    if (!active(receipt) || !isReceiptRow(receipt)) throw fail('This receipt was already changed. Refresh and try again.');
    return approve(client, receipt, { category, exception: item.reason, adminUserId });
  }
  if (item.action === 'stripe') {
    const entry = await lockEntry(client, item.lineId);
    if (!isStatementRow(entry) || !['income', 'transfer'].includes(entry.transaction_type)) throw fail('Only a bank deposit can be matched to a Stripe payout.', 400);
    if (await isProtected(client, entry.id)) throw fail('This line is linked to another entry. Undo that first.');
    const payout = (await client.query(`SELECT id,amount_cents,currency FROM bookkeeping_stripe_activity WHERE id=$1 AND livemode=$2 AND reporting_category='payout'`, [String(item.stripeId || ''), livemode])).rows[0];
    if (!payout || Number(payout.amount_cents) >= 0 || Math.abs(Number(payout.amount_cents)) !== cents(entry.total) || payout.currency.toUpperCase() !== code(entry)) throw fail('That Stripe payout is a different amount. Refresh and try again.');
    const used = await client.query('SELECT 1 FROM bookkeeping_consolidations WHERE stripe_activity_id=$1', [payout.id]);
    if (used.rowCount) throw fail('That Stripe payout is already matched to another deposit.');
    const previous = { duplicate: valuesOf(entry) };
    await client.query("UPDATE bookkeeping_transactions SET transaction_type='transfer' WHERE id=$1", [entry.id]);
    return link(client, { duplicate: entry, stripeId: payout.id, reason: 'Bank deposit matched to its Stripe payout', previous, adminUserId });
  }
  if (item.action === 'dismiss_ai') {
    // "seen" stays, so the same receipt is not suggested for this line again.
    const row = await lockRow(client, item.lineId);
    return client.query("UPDATE bookkeeping_transactions SET ai_match=COALESCE(ai_match,'{}'::jsonb) || '{\"receiptIds\":[]}'::jsonb WHERE id=$1", [row.id]);
  }
  if (item.action === 'keep_both') {
    const row = await lockRow(client, item.duplicateId);
    if (!active(row)) throw fail('This entry was already changed. Refresh and try again.');
    return client.query('UPDATE bookkeeping_transactions SET duplicate_reviewed=true WHERE id=$1', [row.id]);
  }
  if (item.action === 'duplicate') {
    if (!validId(item.keeperId) || String(item.keeperId) === String(item.duplicateId)) throw fail('Choose which copy to keep.', 400);
    const duplicate = await lockRow(client, item.duplicateId), original = await lockRow(client, item.keeperId);
    if (!active(duplicate)) throw fail('This entry was already removed. Refresh and try again.');
    if (cents(duplicate.total) !== cents(original.total) || code(duplicate) !== code(original) || isStatementRow(duplicate) !== isStatementRow(original)) throw fail('These entries are no longer the same. Refresh and try again.');
    const stripe = active(original) ? null : (await client.query('SELECT stripe_activity_id FROM bookkeeping_consolidations WHERE duplicate_transaction_id=$1', [original.id])).rows[0]?.stripe_activity_id;
    const keeper = stripe ? null : await lockEntry(client, original.id);
    if (keeper && String(keeper.id) === String(duplicate.id)) throw fail('These entries are already linked.');
    if (await isProtected(client, duplicate.id)) throw fail('The extra copy is linked to a receipt or a paid bill. Undo that first.');
    const previous = { duplicate: valuesOf(duplicate), ...(keeper ? { keeper: valuesOf(keeper) } : {}) };
    // Removing a copy must never remove an approved expense from the books.
    if (keeper && duplicate.status === 'approved' && keeper.status !== 'approved') await approve(client, keeper, { category: keeper.category || duplicate.category, adminUserId });
    return link(client, { duplicate, keeper, stripeId: stripe, reason: 'Duplicate copy removed', previous, adminUserId });
  }
  throw fail('Choose a valid action.', 400);
}

// Restore one match. The kept entry returns to how it was once nothing else depends on it.
export async function undoConsolidation(client, id) {
  const removed = await client.query('DELETE FROM bookkeeping_consolidations WHERE id=$1 RETURNING *', [id]);
  const row = removed.rows[0];
  if (!row) throw fail('This match was already undone.', 404);
  const before = row.previous_values?.duplicate;
  await client.query('UPDATE bookkeeping_transactions SET status=$2,transaction_type=COALESCE($3,transaction_type) WHERE id=$1', [row.duplicate_transaction_id, row.previous_status, before?.transaction_type ?? null]);
  const keeper = row.previous_values?.keeper;
  if (row.keeper_transaction_id && keeper && !(await isProtected(client, row.keeper_transaction_id))) {
    await client.query('UPDATE bookkeeping_transactions SET status=$2,transaction_type=$3,category=$4,receipt_exception=$5 WHERE id=$1 AND status<>\'void\'',
      [row.keeper_transaction_id, keeper.status, keeper.transaction_type, keeper.category, keeper.receipt_exception]);
  }
  const documents = await client.query('SELECT DISTINCT document_id FROM bookkeeping_transactions WHERE id=ANY($1::bigint[]) AND document_id IS NOT NULL', [[row.duplicate_transaction_id, row.keeper_transaction_id].filter(Boolean)]);
  for (const { document_id: documentId } of documents.rows) {
    await refreshDocument(client, documentId);
    // A file attached by hand was never read. Let AI read it if it is no longer attached.
    await client.query(`UPDATE bookkeeping_documents SET processing_status='uploaded',metadata=metadata - 'attached' WHERE id=$1 AND metadata->>'attached'='true'
      AND NOT EXISTS (SELECT 1 FROM bookkeeping_transactions t WHERE t.document_id=$1 AND (t.status<>'void' OR EXISTS (SELECT 1 FROM bookkeeping_consolidations c WHERE c.duplicate_transaction_id=t.id)))`, [documentId]);
  }
  return row;
}

async function undoLine(client, lineId) {
  const line = await lockRow(client, lineId);
  const links = await client.query(`SELECT c.id,c.stripe_activity_id,c.keeper_transaction_id,d.document_type,c.duplicate_transaction_id FROM bookkeeping_consolidations c
    JOIN bookkeeping_transactions t ON t.id=c.duplicate_transaction_id LEFT JOIN bookkeeping_documents d ON d.id=t.document_id
    WHERE c.duplicate_transaction_id=$1 OR c.keeper_transaction_id=$1 ORDER BY c.id DESC`, [lineId]);
  // Copies removed from overlapping statements stay removed.
  const own = links.rows.filter(row => String(row.duplicate_transaction_id) === String(lineId) || isReceiptRow(row));
  for (const row of own) await undoConsolidation(client, row.id);
  if (own.length) return;
  if (line.status !== 'approved') throw fail('There is nothing to undo on this line.');
  const bill = await client.query("SELECT 1 FROM bookkeeping_bills WHERE paid_transaction_id=$1 AND status='paid'", [lineId]);
  if (bill.rowCount) throw fail('This entry paid a bill. Unlink the bill first.');
  await client.query("UPDATE bookkeeping_transactions SET status='pending',receipt_exception=NULL WHERE id=$1", [lineId]);
  await refreshDocument(client, line.document_id);
}

async function inTransaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (['55P03', '40P01'].includes(error.code)) throw fail('Bookkeeping is being updated. Wait a moment and try again.');
    if (error.code === '42703') throw fail(`One-time setup needed: run ${MATCHING_MIGRATION} on the database.`, 503);
    if (['23505', '23514'].includes(error.code)) throw fail('This entry is linked to a paid bill or another entry. Undo that first.');
    throw error;
  } finally { client.release(); }
}

// Attach a photo or PDF straight to a statement line. No AI needed: the bank
// already supplied the amount and date.
export async function attachDocumentToLine({ pool, lineId, documentId, category, adminUserId }) {
  if (!validId(lineId) || !validId(documentId)) throw fail('Choose a statement line and a file.', 400);
  return inTransaction(pool, async client => {
    const document = (await client.query('SELECT id,document_type,processing_status,metadata FROM bookkeeping_documents WHERE id=$1 FOR UPDATE', [documentId])).rows[0];
    if (!document) throw fail('File not found.', 404);
    if (['bank_statement', 'credit_card_statement'].includes(document.document_type)) throw fail('That file is a statement. Choose a receipt or invoice.', 400);
    if (document.processing_status === 'processing' || document.metadata?.ai_queued) throw fail('That file is still being read. Try again in a minute.');
    const rows = await client.query("SELECT id FROM bookkeeping_transactions WHERE document_id=$1 AND status NOT IN ('void','rejected') ORDER BY id", [documentId]);
    if (rows.rowCount > 1) throw fail(`That file has ${rows.rowCount} separate entries. Use “Choose a receipt” to pick the right one.`);
    if (rows.rowCount) return matchReceipts(client, { lineId, receiptIds: [rows.rows[0].id], allowDifference: true, category }, adminUserId);
    const entry = await lockEntry(client, lineId);
    if (entry.transaction_type === 'transfer') throw fail('Transfers do not need a receipt.', 400);
    const copy = (await client.query(`INSERT INTO bookkeeping_transactions (document_id,uploaded_by_admin_user_id,transaction_date,vendor,description,total,currency,category,transaction_type,status,notes)
      VALUES ($1,$2,$3,$4,'Receipt attached to a statement line',$5,$6,$7,$8,'void','Attached by hand') RETURNING *`,
    [documentId, adminUserId, entry.transaction_date, entry.vendor, entry.total, entry.currency, entry.category, entry.transaction_type])).rows[0];
    const existing = await client.query('SELECT previous_values FROM bookkeeping_consolidations WHERE keeper_transaction_id=$1 ORDER BY id LIMIT 1', [entry.id]);
    const keeper = existing.rows[0]?.previous_values?.keeper || valuesOf(entry);
    await client.query(`UPDATE bookkeeping_documents SET processing_status='approved',error_message=NULL,document_type=CASE WHEN document_type='invoice' THEN 'invoice' ELSE 'receipt' END,
      metadata=COALESCE(metadata,'{}'::jsonb) || '{"attached":true}'::jsonb WHERE id=$1`, [documentId]);
    await approve(client, entry, { category, exception: null, adminUserId });
    await link(client, { duplicate: copy, keeper: entry, reason: 'Receipt attached to its statement line', previous: { keeper, duplicate: valuesOf(copy) }, previousStatus: 'void', adminUserId });
  });
}

export function registerMatchingRoutes(app, { pool, notify = () => {}, askAi = checkWithChatGpt }) {
  const routes = bookkeepingRoutes(app);
  routes.get('/api/bookkeeping/matching', async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (!(await matchingReady(client))) { await client.query('ROLLBACK'); return res.json({ setupRequired: MATCHING_MIGRATION }); }
      const data = await loadMatchData(client);
      await client.query('COMMIT');
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
      const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : today.slice(0, 4);
      const board = buildMatchBoard(data), coverage = statementCoverage({ ...data, today });
      const progress = new Map();
      for (const line of board.lines) {
        const item = progress.get(line.documentId) || { total: 0, done: 0 };
        item.total++; if (line.state === 'done') item.done++; progress.set(line.documentId, item);
      }
      const statement = String(req.query.statement || '');
      const inScope = line => !statement || line.documentId === statement;
      // Finished lines pile up over the years; the full history loads one statement at a time.
      const done = board.lines.filter(line => line.state === 'done' && inScope(line));
      return res.json({ year, aiAvailable: aiAvailable(), counts: board.counts, receipts: board.receipts,
        lines: [...board.lines.filter(line => line.state !== 'done' && inScope(line)), ...done.slice(0, statement ? 5000 : 200)], doneCount: done.length,
        statements: coverage.statements.map(item => ({ ...item, ...(progress.get(item.id) || { total: 0, done: 0 }) })).sort((a, b) => String(b.end).localeCompare(String(a.end))),
        accounts: coverage.accountsFor(year) });
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  });

  // Everything this entry could be linked to as a reimbursement, from either side.
  routes.get('/api/bookkeeping/reimbursements/:id', async (req, res) => {
    const { rows, links } = await inTransaction(pool, async client => {
      if (!(await matchingReady(client))) throw fail(`One-time setup needed: run ${MATCHING_MIGRATION} on the database.`, 503);
      return loadMatchData(client);
    });
    const byId = new Map(rows.map(row => [String(row.id), row])), entry = byId.get(String(req.params.id));
    if (!entry || !active(entry)) throw fail('This entry was already changed. Refresh and try again.', 404);
    // Skip purchases that were already paid, and payments that already have their own receipt.
    const paid = new Set(), settled = new Set();
    for (const item of links) {
      const keeper = String(item.keeper_transaction_id), other = byId.get(String(item.duplicate_transaction_id));
      if (isReimbursement(item) || (other && isStatementRow(other))) paid.add(keeper);
      if (!isReimbursement(item) && other && isReceiptRow(other)) settled.add(keeper);
    }
    const isPurchase = row => isReceiptRow(row) && row.transaction_type === 'expense' && !paid.has(String(row.id));
    const looksPaid = row => /reimburs|pay ?back|paid back|zelle|venmo/i.test(`${row.vendor} ${row.description}`);
    // A store receipt is a purchase, unless it is a screenshot of the payment itself.
    const isPayment = row => canReimburse(row) && row.document_type !== 'tax_document' && (!['receipt', 'invoice'].includes(row.document_type) || looksPaid(row)) && !settled.has(String(row.id));
    const roles = [...(isPurchase(entry) ? ['purchase'] : []), ...(isPayment(entry) ? ['payment'] : [])];
    if (!roles.length) throw fail('This entry is already matched, or it is not money you spent. Undo its match first.');
    const others = rows.filter(row => active(row) && row !== entry && cents(row.total) > 0 && code(row) === code(entry));
    const list = test => others.filter(test).map(row => ({ ...brief(row), type: 'expense' }));
    return res.json({ entry: { ...brief(entry), type: 'expense' }, roles, role: looksPaid(entry) && roles.includes('payment') ? 'payment' : roles[0],
      purchases: roles.includes('payment') ? list(isPurchase) : [], payments: roles.includes('purchase') ? list(isPayment) : [] });
  });

  // Each line is saved on its own, so one stale line cannot undo the others.
  routes.post('/api/bookkeeping/matching/confirm', async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length || items.length > 500) return res.status(400).json({ message: 'Choose between 1 and 500 lines.' });
    const failed = [];
    for (const [index, item] of items.entries()) {
      try { await inTransaction(pool, client => applyItem(client, item, req.adminUser.id, liveMode())); }
      catch (error) {
        if (!error.statusCode) console.warn('Bookkeeping match failed:', error.message);
        failed.push({ index, message: error.statusCode ? error.message : 'This line could not be saved. Try again.' });
      }
    }
    const saved = items.length - failed.length;
    if (saved) notify({ reason: 'bookkeeping_changed' });
    if (!saved) return res.status(409).json({ message: failed[0].message, saved, failed });
    return res.json({ saved, failed });
  });

  // Ask ChatGPT about lines the rules could not settle. It only leaves a suggestion;
  // nothing is matched until someone confirms it. The screen sends a few lines at a time.
  routes.post('/api/bookkeeping/matching/ai-check', async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.lineIds) ? req.body.lineIds : []).filter(validId).map(String))];
    if (!ids.length || ids.length > AI_BATCH) return res.status(400).json({ message: `Choose between 1 and ${AI_BATCH} lines.` });
    // Read first and let go of the database: the answer can take a minute.
    const { rows, board } = await inTransaction(pool, async client => {
      if (!(await matchingReady(client))) throw fail(`One-time setup needed: run ${MATCHING_MIGRATION} on the database.`, 503);
      const data = await loadMatchData(client);
      return { rows: data.rows, board: buildMatchBoard(data) };
    });
    const lines = board.lines.filter(line => ids.includes(line.id) && line.state === 'missing' && line.aiReceipts.length);
    if (!lines.length) return res.json({ checked: 0, suggested: 0 });
    const found = await askAi({ lines, receipts: board.receipts });
    const seenBefore = new Map(rows.map(row => [String(row.id), row.ai_match?.seen || []]));
    await inTransaction(pool, async client => {
      for (const line of lines) await client.query('UPDATE bookkeeping_transactions SET ai_match=$2::jsonb WHERE id=$1',
        [line.id, JSON.stringify({ receiptIds: [], ...found.get(line.id), seen: [...new Set([...seenBefore.get(line.id), ...line.aiReceipts])].slice(-200), checkedAt: new Date().toISOString() })]);
    });
    notify({ reason: 'bookkeeping_changed' });
    return res.json({ checked: lines.length, suggested: found.size });
  });

  routes.post('/api/bookkeeping/matching/undo', async (req, res) => {
    const ids = (Array.isArray(req.body?.lineIds) ? req.body.lineIds : []).filter(validId).slice(0, 500);
    if (!ids.length) return res.status(400).json({ message: 'Choose a line to undo.' });
    await inTransaction(pool, async client => { for (const id of ids) await undoLine(client, id); });
    notify({ reason: 'bookkeeping_changed' });
    return res.json({ undone: ids.length });
  });
}
