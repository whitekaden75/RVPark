import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { attachDocumentToLine, loadMatchData, registerMatchingRoutes, undoConsolidation } from './bookkeeping-match-actions.js';
import { buildMatchBoard } from './bookkeeping-matching.js';
import { buildFinanceReport } from './bookkeeping-finance.js';

// Use a disposable local database only.
const databaseUrl = process.env.RVPARK_TEST_DATABASE_URL;
if (databaseUrl && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname)) throw new Error('Bookkeeping PostgreSQL tests require a disposable local database.');

const baseSchema = `CREATE TABLE admin_users (id bigint PRIMARY KEY); INSERT INTO admin_users VALUES (7);
  CREATE TABLE bookkeeping_categories (id bigserial PRIMARY KEY,name text UNIQUE,category_type text,is_active boolean DEFAULT true);
  CREATE TABLE bookkeeping_documents (id bigserial PRIMARY KEY,original_filename text,document_type text NOT NULL DEFAULT 'other',processing_status text NOT NULL DEFAULT 'uploaded',metadata jsonb NOT NULL DEFAULT '{}',error_message text);
  CREATE TABLE bookkeeping_transactions (id bigserial PRIMARY KEY,document_id bigint NOT NULL REFERENCES bookkeeping_documents(id),uploaded_by_admin_user_id bigint,transaction_date date,vendor text,description text,
    subtotal numeric(12,2),tax numeric(12,2),total numeric(12,2) NOT NULL CHECK (total>=0),currency char(3) NOT NULL DEFAULT 'USD',category text,payment_account text,
    transaction_type text NOT NULL DEFAULT 'expense' CHECK (transaction_type IN ('income','expense','transfer','refund','adjustment')),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','void')),notes text,approved_by_admin_user_id bigint,approved_at timestamptz);`;

async function withDatabase(t, work, { migrate = true } = {}) {
  const schema = `match_test_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  try {
    await pool.query(`CREATE SCHEMA ${schema}`); await pool.query(baseSchema);
    await pool.query(await readFile(new URL('../../sql/2026-10-06_bookkeeping_finance.sql', import.meta.url), 'utf8'));
    if (migrate) await pool.query(await readFile(new URL('../../sql/2026-12-30_bookkeeping_statement_matching.sql', import.meta.url), 'utf8'));
    await pool.query(`INSERT INTO bookkeeping_documents (id,original_filename,document_type,processing_status) VALUES
      (1,'october.pdf','bank_statement','needs_review'),(2,'depot.jpg','receipt','needs_review'),(3,'grange.pdf','invoice','needs_review'),(4,'photo.jpg','other','queued'),(5,'october-again.pdf','bank_statement','needs_review')`);
    await pool.query("SELECT setval('bookkeeping_documents_id_seq',5)");
    const handlers = new Map(), events = [];
    const app = Object.fromEntries(['get', 'post', 'patch', 'delete'].map(method => [method, (path, ...list) => handlers.set(`${method} ${path}`, list.at(-1))]));
    const ai = { calls: [], answer: () => new Map() };
    registerMatchingRoutes(app, { pool, notify: event => events.push(event.reason), askAi: async question => { ai.calls.push(question); return ai.answer(question); } });
    const call = async (route, body = {}, query = {}, params = {}) => {
      const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
      await handlers.get(route)({ body, query, params, adminUser: { id: 7 } }, res);
      return { status: res.statusCode, ...res.body };
    };
    const add = async (documentId, vendor, total, extra = {}) => {
      const row = { transaction_type: 'expense', status: 'pending', transaction_date: '2026-10-06', category: null, ...extra };
      return (await pool.query(`INSERT INTO bookkeeping_transactions (document_id,vendor,total,transaction_type,status,transaction_date,category,payment_account) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [documentId, vendor, total, row.transaction_type, row.status, row.transaction_date, row.category, row.payment_account || null])).rows[0].id;
    };
    const get = async id => (await pool.query('SELECT *,transaction_date::text FROM bookkeeping_transactions WHERE id=$1', [id])).rows[0];
    const expenses = async () => buildFinanceReport({ transactions: (await pool.query('SELECT *,transaction_date::text FROM bookkeeping_transactions')).rows }).summary.totalExpenses;
    const confirm = (...items) => call('post /api/bookkeeping/matching/confirm', { items });
    const undo = (...lineIds) => call('post /api/bookkeeping/matching/undo', { lineIds });
    const board = async () => { const client = await pool.connect(); try { return buildMatchBoard(await loadMatchData(client, true)); } finally { client.release(); } };
    await work({ pool, call, add, get, expenses, confirm, undo, board, events, ai });
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await pool.end();
  }
}
const options = { skip: !databaseUrl };

test('confirming a match counts the purchase once, and Undo restores both entries exactly', options, t => withDatabase(t, async ({ add, get, confirm, undo, expenses, board, events, pool }) => {
  const line = await add(1, 'HOME DEPOT #4012', 48, { category: 'Supplies' }), slip = await add(2, 'The Home Depot', 40, { category: 'Repairs', status: 'approved' });
  assert.equal(await expenses(), 40);
  const refused = await confirm({ action: 'receipt', lineId: line, receiptIds: [slip] });
  assert.equal(refused.status, 409); assert.match(refused.message, /amounts are different/); assert.equal((await get(line)).status, 'pending');
  assert.equal((await confirm({ action: 'receipt', lineId: line, receiptIds: [slip], allowDifference: true, category: 'Repairs' })).saved, 1);
  assert.equal(await expenses(), 48, 'The bank amount is what was paid');
  assert.deepEqual([(await get(line)).status, (await get(line)).category, (await get(slip)).status], ['approved', 'Repairs', 'void']);
  assert.equal((await board()).lines[0].state, 'done');
  assert.equal((await pool.query('SELECT processing_status FROM bookkeeping_documents WHERE id=1')).rows[0].processing_status, 'approved');
  assert.equal((await confirm({ action: 'receipt', lineId: line, receiptIds: [slip], allowDifference: true })).status, 409);
  assert.equal((await undo(line)).undone, 1);
  assert.deepEqual([(await get(line)).status, (await get(line)).category, (await get(slip)).status], ['pending', 'Supplies', 'approved']);
  assert.equal(await expenses(), 40);
  assert.deepEqual(events, ['bookkeeping_changed', 'bookkeeping_changed']);
}));

test('several receipts can cover one charge, and undo puts everything back', options, t => withDatabase(t, async ({ add, get, confirm, undo, expenses }) => {
  const line = await add(1, 'AMZN Mktp', 60), a = await add(2, 'Amazon', 35), b = await add(3, 'Amazon', 25);
  assert.equal((await confirm({ action: 'receipt', lineId: line, receiptIds: [a, b], category: 'Supplies' })).saved, 1);
  assert.equal(await expenses(), 60);
  await undo(line);
  for (const id of [line, a, b]) assert.equal((await get(id)).status, 'pending');
  assert.equal(await expenses(), 0);
}));

test('a receipt that already paid a bill stays, and the bank line folds into it', options, t => withDatabase(t, async ({ pool, add, get, confirm, undo, expenses, board }) => {
  const line = await add(1, 'GRANGE COOP', 75), invoice = await add(3, 'Grange Co-op', 75, { status: 'approved', category: 'Supplies' });
  await pool.query(`INSERT INTO bookkeeping_bills (vendor,bill_date,due_date,amount,status,paid_transaction_id,created_by_admin_user_id) VALUES ('Grange','2026-10-01','2026-10-30',75,'paid',$1,7)`, [invoice]);
  assert.equal((await confirm({ action: 'receipt', lineId: line, receiptIds: [invoice] })).saved, 1);
  assert.deepEqual([(await get(line)).status, (await get(invoice)).status, await expenses()], ['void', 'approved', 75]);
  assert.equal((await board()).lines[0].state, 'done');
  await undo(line);
  assert.deepEqual([(await get(line)).status, (await get(invoice)).status, await expenses()], ['pending', 'approved', 75]);
}));

test('Stripe deposits leave income, and undo restores the original type', options, t => withDatabase(t, async ({ pool, add, get, confirm, undo }) => {
  const line = await add(1, 'STRIPE', 1250, { transaction_type: 'income', status: 'approved' }), again = await add(1, 'STRIPE', 1250, { transaction_type: 'income' });
  await pool.query(`INSERT INTO bookkeeping_stripe_activity (id,occurred_at,available_at,currency,amount_cents,fee_cents,net_cents,activity_type,reporting_category,balance_status,livemode)
    VALUES ('txn_1','2026-10-05','2026-10-07','usd',-125000,0,-125000,'payout','payout','available',true),('txn_2','2026-10-05','2026-10-07','usd',125000,0,125000,'charge','charge','available',true)`);
  assert.equal((await confirm({ action: 'stripe', lineId: line, stripeId: 'txn_2' })).status, 409);
  assert.equal((await confirm({ action: 'stripe', lineId: line, stripeId: 'txn_1' })).saved, 1);
  assert.deepEqual([(await get(line)).status, (await get(line)).transaction_type], ['void', 'transfer']);
  assert.match((await confirm({ action: 'stripe', lineId: again, stripeId: 'txn_1' })).message, /already matched/);
  await undo(line);
  assert.deepEqual([(await get(line)).status, (await get(line)).transaction_type], ['approved', 'income']);
}));

test('lines without receipts, transfers, income, cash receipts and duplicates save independently', options, t => withDatabase(t, async ({ add, get, confirm, undo, board, expenses }) => {
  const fee = await add(1, 'SERVICE CHARGE', 12), move = await add(1, 'TO SAVINGS', 500, { transaction_type: 'income', category: 'Revenue' }), sale = await add(1, 'FIREWOOD', 30, { transaction_type: 'income' });
  const cash = await add(2, 'Fruit stand', 9), first = await add(1, 'CHEVRON', 40, { transaction_date: '2026-10-09' }), copy = await add(5, 'CHEVRON', 40, { transaction_date: '2026-10-09', status: 'approved', category: 'Vehicle & Fuel' });
  const result = await confirm({ action: 'no_receipt', lineId: fee, reason: 'bank_fee', category: 'Bank & Payment Fees' }, { action: 'transfer', lineId: move }, { action: 'income', lineId: sale, category: 'Revenue' },
    { action: 'cash_receipt', receiptId: cash, reason: 'paid_cash', category: 'Supplies' }, { action: 'no_receipt', lineId: 99999, reason: 'lost' }, { action: 'no_receipt', lineId: fee, reason: 'made up' }, { action: 'duplicate', duplicateId: copy, keeperId: first });
  assert.equal(result.saved, 5); assert.deepEqual(result.failed.map(item => item.index), [4, 5]);
  assert.deepEqual([(await get(fee)).receipt_exception, (await get(fee)).category], ['bank_fee', 'Bank & Payment Fees']);
  assert.deepEqual([(await get(move)).transaction_type, (await get(move)).category, (await get(move)).status], ['transfer', null, 'approved']);
  assert.equal((await get(cash)).receipt_exception, 'paid_cash');
  // The removed copy was approved, so the kept one is approved with its category.
  assert.deepEqual([(await get(copy)).status, (await get(first)).status, (await get(first)).category], ['void', 'approved', 'Vehicle & Fuel']);
  assert.equal(await expenses(), 61);
  const state = (await board()).lines.find(row => row.id === String(first)); assert.equal(state.state, 'missing');
  await undo(fee); assert.deepEqual([(await get(fee)).status, (await get(fee)).receipt_exception], ['pending', null]);
}));

test('a photo attached by hand becomes the receipt without AI, and undo frees the file', options, t => withDatabase(t, async ({ pool, add, get, undo, board, expenses }) => {
  const line = await add(1, 'PLUMBER', 320);
  await attachDocumentToLine({ pool, lineId: line, documentId: 4, category: 'Repairs', adminUserId: 7 });
  assert.equal(await expenses(), 320, 'The attached copy must not be a second expense');
  const [row] = (await board()).lines; assert.equal(row.state, 'done'); assert.equal(row.receipts[0].filename, 'photo.jpg');
  await undo(line);
  assert.equal((await get(line)).status, 'pending');
  assert.equal((await pool.query('SELECT processing_status FROM bookkeeping_documents WHERE id=4')).rows[0].processing_status, 'uploaded');
  assert.equal(await expenses(), 0);
  const slip = await add(2, 'Plumber', 300);
  await attachDocumentToLine({ pool, lineId: line, documentId: 2, adminUserId: 7 });
  assert.equal((await get(slip)).status, 'void');
  await assert.rejects(attachDocumentToLine({ pool, lineId: line, documentId: 5, adminUserId: 7 }), /statement/);
}));

test('Check with AI only leaves a suggestion: the books change when it is confirmed, and "Not a match" is remembered', options, t => withDatabase(t, async ({ pool, call, add, get, confirm, undo, board, expenses, events, ai }) => {
  const line = await add(1, 'BLUEWATER HOLDINGS LLC', 40, { transaction_date: '2026-10-20' }), other = await add(1, 'CITY WATER', 900), slip = await add(2, 'Leslie Pools', 36);
  const before = [await get(line), await get(slip)];
  const check = (...lineIds) => call('post /api/bookkeeping/matching/ai-check', { lineIds });
  const row = async () => (await board()).lines.find(item => item.id === String(line));

  assert.equal((await check()).status, 400);
  assert.equal((await check(...Array.from({ length: 21 }, (_, index) => index + 1))).status, 400, 'large checks are split up by the screen');
  assert.deepEqual(await check(other), { status: 200, checked: 0, suggested: 0 });
  assert.equal(ai.calls.length, 0, 'no charge when there is nothing to compare');

  ai.answer = () => { throw Object.assign(new Error('ChatGPT could not finish this check. Try again.'), { statusCode: 502 }); };
  const failed = await check(line);
  assert.deepEqual([failed.status, /could not finish/.test(failed.message)], [502, true]);
  assert.equal((await get(line)).ai_match, null, 'a failed check is not remembered as checked');

  ai.answer = () => new Map([[String(line), { receiptIds: [String(slip)], confidence: 'likely', reason: 'Same company.' }]]);
  assert.deepEqual(await check(line, other), { status: 200, checked: 1, suggested: 1 });
  assert.deepEqual(ai.calls.at(-1).lines.map(item => item.id), [String(line)]);
  assert.equal(events.at(-1), 'bookkeeping_changed');
  assert.equal((await row()).state, 'check');
  assert.deepEqual([await get(line), await get(slip)].map(item => ({ ...item, ai_match: null })), before, 'nothing is recorded yet');
  assert.equal(await expenses(), 0);

  const { suggestion } = await row();
  assert.equal((await confirm({ action: 'receipt', lineId: line, receiptIds: suggestion.receiptIds, allowDifference: true })).saved, 1);
  assert.equal(await expenses(), 40);
  await undo(line);
  assert.equal(await expenses(), 0);
  assert.equal((await row()).suggestion.ai, 'likely', 'undo brings the suggestion back');

  assert.equal((await confirm({ action: 'dismiss_ai', lineId: line })).saved, 1);
  assert.deepEqual([(await row()).state, (await row()).aiReceipts, (await row()).aiChecked], ['missing', [], true]);
  const calls = ai.calls.length;
  assert.equal((await check(line)).checked, 0);
  assert.equal(ai.calls.length, calls, 'a rejected receipt is not paid for twice');
  await add(3, 'Pool Barn', 41);
  ai.answer = () => new Map();
  assert.deepEqual(await check(line), { status: 200, checked: 1, suggested: 0 });
  assert.equal((await get(line)).ai_match.seen.length, 2);
}));

test('the screen explains the one-time setup, and old matches can still be undone, before the migration runs', options, t => withDatabase(t, async ({ pool, call, add, get }) => {
  assert.match((await call('get /api/bookkeeping/matching')).setupRequired, /2026-12-30/);
  const a = await add(1, 'CHEVRON', 40, { status: 'void' }), b = await add(2, 'Chevron', 40);
  const { rows: [link] } = await pool.query(`INSERT INTO bookkeeping_consolidations (duplicate_transaction_id,keeper_transaction_id,previous_status,reason,created_by_admin_user_id) VALUES ($1,$2,'approved','old',7) RETURNING id`, [a, b]);
  const client = await pool.connect(); try { await undoConsolidation(client, link.id); } finally { client.release(); }
  assert.equal((await get(a)).status, 'approved');
}, { migrate: false }));

test('a personal purchase and its reimbursement count as one expense, and undo restores both', options, t => withDatabase(t, async ({ pool, add, get, confirm, undo, expenses, board, call }) => {
  const slip = await add(2, 'The Home Depot', 120, { category: 'Repairs', status: 'approved' });
  // Weeks later, a different name, and the bank called it a transfer.
  const zelle = await add(1, 'ZELLE TO SAM', 120, { transaction_type: 'transfer', transaction_date: '2026-11-20' });
  await pool.query("UPDATE bookkeeping_transactions SET receipt_exception='other_account' WHERE id=$1", [slip]);
  const options = await call('get /api/bookkeeping/reimbursements/:id', {}, {}, { id: zelle });
  assert.deepEqual([options.roles, options.role, options.purchases.map(row => row.id)], [['payment'], 'payment', [String(slip)]]);
  assert.deepEqual((await call('get /api/bookkeeping/reimbursements/:id', {}, {}, { id: slip })).payments.map(row => row.id), [String(zelle)]);
  assert.equal((await confirm({ action: 'reimbursement', lineId: zelle, receiptIds: [slip] })).saved, 1);
  assert.equal(await expenses(), 120);
  const kept = await get(zelle);
  assert.deepEqual([kept.status, kept.transaction_type, kept.category, (await get(slip)).status], ['approved', 'expense', 'Repairs', 'void']);
  const line = (await board()).lines[0]; assert.equal(line.state, 'done'); assert.equal(line.receipts[0].paidBack, true);
  await undo(zelle);
  assert.deepEqual([(await get(zelle)).status, (await get(zelle)).transaction_type, (await get(slip)).status, (await get(slip)).receipt_exception], ['pending', 'transfer', 'approved', 'other_account']);
  assert.equal(await expenses(), 120);
}));

test('two entries typed by hand can be linked, and the statement line can still match later', options, t => withDatabase(t, async ({ pool, add, get, confirm, undo, expenses, call }) => {
  await pool.query('ALTER TABLE bookkeeping_transactions ALTER COLUMN document_id DROP NOT NULL');
  const bought = await add(null, 'Grange', 30, { status: 'approved' }), more = await add(null, 'Lowes', 20, { status: 'approved' }), paid = await add(null, 'Reimburse Sam', 50, { status: 'approved' });
  assert.equal(await expenses(), 100);
  const options = await call('get /api/bookkeeping/reimbursements/:id', {}, {}, { id: paid });
  assert.deepEqual([options.roles, options.role], [['purchase', 'payment'], 'payment']);
  assert.equal((await confirm({ action: 'reimbursement', lineId: paid, receiptIds: [bought, more] })).saved, 1);
  assert.equal(await expenses(), 50);
  const bank = await add(1, 'ZELLE SAM', 50);
  assert.equal((await confirm({ action: 'receipt', lineId: bank, receiptIds: [paid] })).saved, 1);
  assert.equal(await expenses(), 50);
  await undo(bank); await undo(paid);
  assert.equal(await expenses(), 100);
  for (const id of [bought, more, paid]) assert.equal((await get(id)).status, 'approved');
}));

test('reimbursements refuse money coming in, uneven amounts, and a purchase that is already paid', options, t => withDatabase(t, async ({ pool, add, confirm, expenses, call }) => {
  const slip = await add(2, 'Depot', 40, { status: 'approved' }), deposit = await add(1, 'DEPOSIT', 40, { transaction_type: 'income' }), payment = await add(1, 'CHECK 10', 45);
  assert.match((await confirm({ action: 'reimbursement', lineId: deposit, receiptIds: [slip] })).message, /left your account/);
  assert.match((await confirm({ action: 'reimbursement', lineId: payment, receiptIds: [slip] })).message, /amounts are different/);
  // This receipt paid a bill, so it stays and the payment folds into it.
  const billed = await add(2, 'Plumber', 90, { status: 'approved' }), first = await add(1, 'ZELLE A', 90), second = await add(1, 'ZELLE B', 90);
  await pool.query("INSERT INTO bookkeeping_bills (vendor,bill_date,due_date,amount,status,paid_transaction_id,created_by_admin_user_id) VALUES ('Plumber','2026-10-01','2026-10-02',90,'paid',$1,7)", [billed]);
  assert.equal((await confirm({ action: 'reimbursement', lineId: first, receiptIds: [billed] })).saved, 1);
  assert.equal(await expenses(), 130);
  // A second payment is real money out and must not disappear.
  assert.match((await confirm({ action: 'reimbursement', lineId: second, receiptIds: [billed] })).message, /already matched to a payment/);
  assert.ok(!(await call('get /api/bookkeeping/reimbursements/:id', {}, {}, { id: second })).purchases.some(row => row.id === String(billed)));
}));
