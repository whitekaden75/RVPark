import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMatchBoard, commonWords, merchantSimilarity, merchantWords, statementCoverage } from './bookkeeping-matching.js';

const receipt = (id, overrides = {}) => ({ id, document_id: id, document_type: 'receipt', source_filename: `${id}.pdf`, status: 'pending', transaction_date: '2026-10-06', vendor: 'The Home Depot', total: '40.00', currency: 'USD', transaction_type: 'expense', category: 'Repairs & Maintenance', ...overrides });
const bank = (id, overrides = {}) => receipt(id, { document_id: 900, document_type: 'bank_statement', source_filename: 'statement.pdf', payment_account: 'Checking 1234', category: 'Supplies', ...overrides });
const payout = (id, overrides = {}) => ({ id, amount_cents: -125000, currency: 'usd', occurred_at: '2026-10-05T12:00:00Z', available_at: '2026-10-07T00:00:00Z', ...overrides });
const line = (board, id) => board.lines.find(row => row.id === String(id));
const similar = (a, b) => merchantSimilarity(merchantWords(a), merchantWords(b));

test('bank descriptions are recognized as the store on the receipt', () => {
  for (const [statement, store] of [['SQ *HOME DEPOT #4012 GRANTS PASS OR', 'The Home Depot'], ['POS PURCHASE 10/05 THE HOME DEPOT 4012', 'Home Depot'], ["LOWE'S #02619 MEDFORD OR", 'Lowe’s Home Centers, LLC'],
    ['AMZN Mktp US*2K4AB1', 'Amazon.com'], ['WM SUPERCENTER #2069', 'Walmart'], ['TST* TAPROCK NORTHWEST GRILL', 'Taprock Northwest Grill'], ['CHEVRON 0093412', 'Chevron'], ['PACIFIC POWER 888-221-7070 OR', 'Pacific Power'], ['HOMEDEPOT.COM 800-430-3376', 'The Home Depot']]) {
    assert.ok(similar(statement, store) >= 0.5, `${statement} should match ${store}`);
  }
  for (const [a, b] of [['CHEVRON 0093412', 'Shell Oil'], ['SAFEWAY #1659', 'Fred Meyer'], ['', 'Chevron'], ['CHECK 1042', 'Grange Co-op']]) assert.ok(similar(a, b) < 0.5, `${a} should not match ${b}`);
});

test('a town name shared by many stores is not evidence of a match', () => {
  const rows = ['SAFEWAY GRANTS PASS', 'CHEVRON GRANTS PASS', 'GRANGE GRANTS PASS', 'DUTCH BROS GRANTS PASS'].map((vendor, id) => bank(id, { vendor }));
  const common = commonWords(rows);
  assert.ok(common.has('grants') && common.has('pass'));
  assert.ok(merchantSimilarity(merchantWords('SAFEWAY GRANTS PASS'), merchantWords('Grants Pass Irrigation'), common) < 0.5);
});

test('two different stores that share one word are never confirmed in bulk', () => {
  const board = buildMatchBoard({ rows: [bank(1, { vendor: 'SP POOL SUPPLY WORLD' }), receipt(2, { vendor: 'Leslie’s Pools' })] });
  assert.equal(line(board, 1).state, 'check');
  assert.match(line(board, 1).suggestion.reason, /names look different/);
});

test('a clear receipt match is ready to confirm, days after purchase and despite a debit card number', () => {
  const board = buildMatchBoard({ rows: [bank(1, { vendor: 'THE HOME DEPOT #4012 GRANTS PASS OR', transaction_date: '2026-10-09' }), receipt(2, { payment_account: 'Visa Debit 9876' })] });
  assert.equal(line(board, 1).state, 'sure');
  assert.equal(line(board, 1).suggestion.id, '2');
  assert.equal(line(board, 1).suggestedCategory, 'Repairs & Maintenance');
  assert.equal(board.counts.looseReceipts, 0);
});

test('tips, wrong cards and unfamiliar names need a look and are never marked as sure', () => {
  for (const [statement, slip] of [[{ total: '48.00' }, {}], [{ document_type: 'credit_card_statement', payment_account: 'Visa 1111' }, { payment_account: 'Visa 2222' }], [{ vendor: 'INTUIT 5551212' }, {}]]) {
    const board = buildMatchBoard({ rows: [bank(1, statement), receipt(2, slip)] });
    assert.equal(line(board, 1).state, 'check'); assert.equal(line(board, 1).suggestion.id, '2');
  }
  const tip = buildMatchBoard({ rows: [bank(1, { total: '48.00' }), receipt(2)] });
  assert.equal(line(tip, 1).suggestion.difference, 8); assert.match(line(tip, 1).suggestion.reason, /tip/);
  for (const statement of [{ total: '90.00' }, { total: '20.00' }, { transaction_date: '2026-11-20' }, { transaction_date: '2026-09-20' }, { currency: 'CAD' }]) {
    assert.equal(line(buildMatchBoard({ rows: [bank(1, statement), receipt(2)] }), 1).state, 'missing');
  }
});

test('invoices can be paid weeks later', () => {
  const rows = [bank(1, { transaction_date: '2026-11-04', vendor: 'GRANGE COOP' }), receipt(2, { document_type: 'invoice', vendor: 'Grange Co-op' })];
  assert.equal(line(buildMatchBoard({ rows }), 1).state, 'sure');
});

test('one receipt is never offered as a sure match for two different charges', () => {
  const board = buildMatchBoard({ rows: [bank(1), bank(2, { transaction_date: '2026-10-07' }), receipt(3)] });
  assert.deepEqual([line(board, 1).state, line(board, 2).state], ['check', 'missing']);
  const pairs = buildMatchBoard({ rows: [bank(1), bank(2), receipt(3), receipt(4, { duplicate_reviewed: true })] });
  assert.deepEqual([line(pairs, 1), line(pairs, 2)].map(row => row.state), ['sure', 'sure']);
  assert.notEqual(line(pairs, 1).suggestion.id, line(pairs, 2).suggestion.id);
});

test('Stripe deposits are matched to payouts, including ones already counted as income by mistake', () => {
  for (const status of ['pending', 'approved']) {
    const board = buildMatchBoard({ rows: [bank(1, { vendor: 'STRIPE TRANSFER', transaction_type: 'income', total: '1250.00', status, transaction_date: '2026-10-07' })], payouts: [payout('txn_1')] });
    assert.equal(line(board, 1).state, 'sure'); assert.equal(line(board, 1).suggestion.kind, 'stripe');
    if (status === 'approved') assert.match(line(board, 1).suggestion.reason, /already counted/);
  }
  const used = buildMatchBoard({ rows: [bank(1, { transaction_type: 'income', total: '1250.00' }), bank(2, { status: 'void' })], links: [{ duplicate_transaction_id: 2, stripe_activity_id: 'txn_1' }], payouts: [payout('txn_1')] });
  assert.equal(line(used, 1).suggestion.kind, 'deposit'); assert.equal(line(used, 2).state, 'done');
});

test('deposits are questioned, transfers are recognized and expenses without a receipt are listed', () => {
  const board = buildMatchBoard({ rows: [bank(1, { transaction_type: 'income' }), bank(2, { transaction_type: 'transfer', vendor: 'VISA PAYMENT' }), bank(3, { vendor: 'Pacific Power' }), bank(4, { vendor: '', total: '5.00' })] });
  assert.deepEqual([1, 2, 3, 4].map(id => [line(board, id).state, line(board, id).suggestion?.kind]), [['check', 'deposit'], ['sure', 'transfer'], ['missing', undefined], ['check', 'fix']]);
  assert.deepEqual(board.counts, { total: 4, done: 0, sure: 1, check: 2, missing: 1, duplicates: 0, looseReceipts: 0 });
});

test('approved expenses still ask for a receipt until one is matched or excused', () => {
  const approved = { status: 'approved' };
  assert.equal(line(buildMatchBoard({ rows: [bank(1, approved)] }), 1).state, 'missing');
  assert.equal(line(buildMatchBoard({ rows: [bank(1, { ...approved, receipt_exception: 'lost' })] }), 1).state, 'done');
  const matched = buildMatchBoard({ rows: [bank(1, approved), receipt(2, { status: 'void' })], links: [{ duplicate_transaction_id: 2, keeper_transaction_id: 1 }] });
  assert.equal(line(matched, 1).state, 'done'); assert.equal(line(matched, 1).receipts[0].filename, '2.pdf');
});

test('matches made on the old screen, where the receipt was kept, still count as done', () => {
  const links = [{ duplicate_transaction_id: 1, keeper_transaction_id: 2 }];
  const done = buildMatchBoard({ rows: [bank(1, { status: 'void' }), receipt(2, { status: 'approved' })], links });
  assert.equal(line(done, 1).state, 'done'); assert.equal(line(done, 1).entryId, '2'); assert.equal(done.receipts.length, 0);
  const pending = buildMatchBoard({ rows: [bank(1, { status: 'void' }), receipt(2)], links });
  assert.deepEqual([line(pending, 1).state, line(pending, 1).suggestion.kind], ['sure', 'approve']);
});

test('the same charge on two overlapping statements is held back so it cannot be counted twice', () => {
  const second = { document_id: 901, payment_account: 'Business Checking ending 1234' };
  const board = buildMatchBoard({ rows: [bank(1), bank(2, second), receipt(3)] });
  assert.equal(line(board, 1).state, 'sure');
  assert.equal(line(board, 2).state, 'duplicate'); assert.equal(line(board, 2).duplicateOf.id, '1');
  const states = extra => line(buildMatchBoard({ rows: [bank(1), bank(2, { ...second, ...extra })] }), 2).state;
  assert.equal(states({ duplicate_reviewed: true }), 'missing');
  assert.equal(states({ payment_account: 'Savings 7777' }), 'missing');
  // Two identical purchases listed in one statement are both real.
  assert.equal(line(buildMatchBoard({ rows: [bank(1), bank(2)] }), 2).state, 'missing');
  const twoFiles = buildMatchBoard({ rows: [bank(1), bank(2), bank(3, second), bank(4, second)] });
  assert.deepEqual([1, 2, 3, 4].map(id => line(twoFiles, id).state), ['missing', 'missing', 'duplicate', 'duplicate']);
});

test('a second photo of a matched receipt is flagged instead of offered again', () => {
  const board = buildMatchBoard({ rows: [bank(1, { status: 'approved' }), receipt(2, { status: 'void' }), receipt(3)], links: [{ duplicate_transaction_id: 2, keeper_transaction_id: 1 }] });
  assert.equal(board.receipts[0].state, 'duplicate'); assert.equal(board.counts.duplicates, 1);
  // The same goes for an overlapping statement uploaded after the old screen kept the receipt.
  const later = buildMatchBoard({ rows: [bank(1, { status: 'void' }), receipt(2, { status: 'approved' }), bank(3, { document_id: 901 })], links: [{ duplicate_transaction_id: 1, keeper_transaction_id: 2 }] });
  assert.equal(line(later, 3).state, 'duplicate');
});

test('categories come from how the same store was approved before', () => {
  const history = [1, 2].map(id => bank(id, { status: 'approved', receipt_exception: 'autopay', vendor: 'PACIFIC POWER 888', category: 'Utilities', transaction_date: `2026-0${id}-05` }));
  const board = buildMatchBoard({ rows: [...history, bank(3, { vendor: 'PACIFIC POWER 999', category: 'Other Expense' }), bank(4, { vendor: 'CHECK 1042', category: 'Other Expense' }), bank(5, { vendor: 'CHECK 1001', category: 'Payroll & Benefits', status: 'approved' })] });
  assert.equal(line(board, 3).suggestedCategory, 'Utilities');
  assert.equal(line(board, 4).suggestedCategory, 'Other Expense');
});

test('statement coverage shows missing months and balances that do not add up', () => {
  const document = (id, statement, extra = {}) => ({ id, original_filename: `${id}.pdf`, document_type: 'bank_statement', metadata: { statement, ...extra } });
  const september = { accountName: 'Checking 1234', accountLast4: '1234', periodStart: '2026-09-01', periodEnd: '2026-09-30', openingBalance: 100, closingBalance: 160 };
  const rows = [bank(1, { document_id: 10, money_direction: 'out' }), bank(2, { document_id: 10, total: '100.00', transaction_type: 'transfer', money_direction: 'in' }), bank(3, { document_id: 10, total: '7.00', status: 'void' })];
  const reset = { transaction_reset_history: [{ entries: [{ id: 3 }] }] };
  const read = documents => statementCoverage({ documents, rows, today: '2026-11-15' });
  const good = read([document(10, september, reset), document(11, { ...september, periodStart: '2026-10-20', periodEnd: '2026-10-31' })]);
  assert.equal(good.statements[0].balanced, true);
  const [account] = good.accountsFor('2026');
  assert.deepEqual(account.months.slice(7, 12).map(month => month.status), ['none', 'full', 'part', 'upcoming', 'upcoming']);
  const off = read([document(10, { ...september, closingBalance: 150 }, reset)]).statements[0];
  assert.deepEqual([off.balanced, off.difference], [false, -10]);
  assert.equal(read([document(10, { ...september, openingBalance: null }, reset)]).statements[0].balanced, null);
  const card = statementCoverage({ documents: [{ ...document(10, { ...september, openingBalance: 500, closingBalance: 440 }, reset), document_type: 'credit_card_statement' }], rows, today: '2026-11-15' });
  assert.equal(card.statements[0].balanced, true);
});
