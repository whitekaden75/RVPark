import test from 'node:test';
import assert from 'node:assert/strict';
import { aiQuestion, askForReceipts } from './bookkeeping-ai-match.js';
import { buildMatchBoard } from './bookkeeping-matching.js';

const receipt = (id, overrides = {}) => ({ id, document_id: id, document_type: 'receipt', source_filename: `${id}.pdf`, status: 'pending', transaction_date: '2026-10-06', vendor: 'Leslie’s Pools', total: '40.00', currency: 'USD', transaction_type: 'expense', category: 'Supplies', payment_account: null, ...overrides });
const bank = (id, overrides = {}) => receipt(id, { document_id: 900, document_type: 'credit_card_statement', source_filename: 'visa.pdf', payment_account: 'Business Visa 5678', category: 'Other Expense', vendor: 'BLUEWATER HOLDINGS LLC', transaction_date: '2026-10-20', ...overrides });
const line = (board, id) => board.lines.find(row => row.id === String(id));
const reply = (matches, inspect = () => {}) => ({ responses: { create: async (request, options) => { inspect(request, options); return { status: 'completed', output_text: JSON.stringify({ matches }) }; } } });
const ask = (board, client) => askForReceipts(client, { lines: board.lines.filter(row => row.aiReceipts?.length), receipts: board.receipts });

test('only leftover lines with a plausible leftover receipt are offered to ChatGPT', () => {
  const board = buildMatchBoard({ rows: [
    bank(1), bank(2, { vendor: 'THE HOME DEPOT #4012', total: '88.00', transaction_date: '2026-10-07' }), bank(3, { vendor: 'CITY WATER', total: '900.00' }),
    receipt(11), receipt(12, { vendor: 'The Home Depot', total: '88.00' }), receipt(13, { vendor: 'Tractor Supply', total: '39.00', transaction_date: null }), receipt(14, { vendor: 'Old Store', total: '41.00', transaction_date: '2026-01-02' }),
  ] });
  assert.equal(line(board, 2).state, 'sure');
  assert.equal(line(board, 2).aiReceipts, undefined, 'a line the rules matched is never sent');
  assert.deepEqual(line(board, 1).aiReceipts, ['11', '13'], 'the receipt already matched by the rules is left out');
  assert.deepEqual(line(board, 3).aiReceipts, [], 'nothing is close to this amount');
  assert.equal(line(board, 3).aiChecked, false);
});

test('account numbers, card numbers and file names are not sent', async () => {
  const board = buildMatchBoard({ rows: [bank(1), receipt(11, { payment_account: 'Visa 4321' })] });
  let sent;
  await ask(board, reply([], (request, options) => { sent = request; assert.ok(options.timeout <= 180000); }));
  const text = JSON.stringify(sent.input);
  for (const secret of ['5678', '4321', 'visa.pdf', '11.pdf']) assert.ok(!text.includes(secret), secret);
  assert.equal(sent.store, false);
  assert.equal(sent.text.format.strict, true);
  assert.deepEqual(aiQuestion(board.lines, board.receipts).payments[0].possibleReceiptIds, ['11']);
});

test('answers are kept only for receipts that were offered, and each receipt is used once', async () => {
  const board = buildMatchBoard({ rows: [bank(1), bank(2, { vendor: 'NORTHSTAR VENTURES', total: '40.00' }), receipt(11), receipt(12, { vendor: 'Pump Shop', total: '900.00' })] });
  const found = await ask(board, reply([
    { lineId: '1', receiptIds: ['11'], confidence: 'possible', reason: 'Same amount.' },
    { lineId: '2', receiptIds: ['11'], confidence: 'likely', reason: '  Parent\ncompany.  ' },
    { lineId: '1', receiptIds: ['12'], confidence: 'likely', reason: 'Not offered.' },
    { lineId: '999', receiptIds: ['11'], confidence: 'likely', reason: 'No such line.' },
  ]));
  assert.deepEqual([...found], [['2', { receiptIds: ['11'], confidence: 'likely', reason: 'Parent company.' }]]);
});

test('unfinished or empty answers are errors, not "no match"', async () => {
  const board = buildMatchBoard({ rows: [bank(1), receipt(11)] });
  for (const response of [{ status: 'incomplete', output_text: '{"matches":[]}' }, { status: 'completed', output_text: '' }, { status: 'completed', output_text: '{}' }])
    await assert.rejects(ask(board, { responses: { create: async () => response } }));
});

test('a suggestion always waits for a yes or no, and is dropped when its receipt is used elsewhere', () => {
  const saved = { receiptIds: ['11'], confidence: 'likely', reason: 'Bluewater owns Leslie’s.', seen: ['11'] };
  const rows = [bank(1, { ai_match: saved }), receipt(11, { total: '36.00', payment_account: 'Visa 4321' })];
  const board = buildMatchBoard({ rows }), item = line(board, 1);
  assert.equal(item.state, 'check', 'never in the Ready list that is confirmed in bulk');
  assert.equal(board.counts.sure, 0);
  assert.deepEqual([item.suggestion.ai, item.suggestion.receiptIds, item.suggestion.amount, item.suggestion.difference, item.suggestedCategory], ['likely', ['11'], 36, 4, 'Supplies']);
  assert.match(item.suggestion.reason, /Bluewater owns Leslie’s\. The receipt shows a different card \(4321\)\./);
  assert.equal(board.receipts[0].suggested, true);
  assert.equal(board.counts.looseReceipts, 0);

  const used = buildMatchBoard({ rows: [rows[0], { ...rows[1], status: 'approved', receipt_exception: 'paid_cash' }] });
  assert.equal(line(used, 1).state, 'missing');
});

test('several receipts can be suggested for one payment', () => {
  const board = buildMatchBoard({ rows: [bank(1, { total: '100.00', ai_match: { receiptIds: ['11', '12'], confidence: 'possible', reason: 'Two pickups.', seen: [] } }), receipt(11, { total: '70.00' }), receipt(12, { total: '30.00' })] });
  const { suggestion } = line(board, 1);
  assert.deepEqual([suggestion.ai, suggestion.amount, suggestion.difference, suggestion.receipts.length], ['possible', 100, 0, 2]);
});

test('checked lines are not sent again until a new receipt arrives', () => {
  const checked = bank(1, { ai_match: { receiptIds: [], seen: ['11'] } });
  const before = line(buildMatchBoard({ rows: [checked, receipt(11)] }), 1);
  assert.deepEqual([before.aiReceipts, before.aiChecked], [[], true]);
  const after = line(buildMatchBoard({ rows: [checked, receipt(11), receipt(12, { vendor: 'Pool Barn', total: '41.00' })] }), 1);
  assert.deepEqual([after.aiReceipts, after.aiChecked], [['12'], false]);
});
