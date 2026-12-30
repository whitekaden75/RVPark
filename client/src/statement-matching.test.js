import test from 'node:test';
import assert from 'node:assert/strict';
import { aiResult, aiStatus, booksYear, closest, confirmItem, fileSize, firstOpenView, progress, rowsForView } from './statement-matching.js';

const line = (id, overrides = {}) => ({ id, state: 'sure', type: 'expense', amount: 40, currency: 'USD', date: '2026-10-06', suggestion: { kind: 'receipt', id: '9', difference: 0 }, ...overrides });
const receipt = (id, overrides = {}) => ({ id, state: 'open', type: 'expense', amount: 40, currency: 'USD', date: '2026-10-06', vendor: 'Store', ...overrides });

test('the main button sends exactly what the line suggested', () => {
  assert.deepEqual(confirmItem(line('1'), 'Supplies'), { action: 'receipt', lineId: '1', receiptIds: ['9'], category: 'Supplies' });
  assert.equal(confirmItem(line('1', { suggestion: { kind: 'receipt', id: '9', difference: 8 } })).allowDifference, true);
  assert.deepEqual(confirmItem(line('1', { suggestion: { kind: 'stripe', id: 'txn_1' } }), 'Supplies'), { action: 'stripe', lineId: '1', stripeId: 'txn_1' });
  assert.deepEqual(confirmItem(line('1', { suggestion: { kind: 'transfer' } }), 'Supplies'), { action: 'transfer', lineId: '1' });
  for (const suggestion of [null, { kind: 'deposit' }, { kind: 'fix' }]) assert.equal(confirmItem(line('1', { suggestion })), null);
});

test('views open on unfinished work and never list a suggested receipt twice', () => {
  const board = { lines: [line('1', { state: 'missing' }), line('2', { state: 'done' }), line('3', { state: 'duplicate' })], receipts: [receipt('4', { suggested: true }), receipt('5'), receipt('6', { state: 'duplicate' })] };
  assert.equal(firstOpenView(board), 'missing');
  assert.deepEqual(rowsForView(board, 'receipts').map(row => row.id), ['5']);
  assert.deepEqual(rowsForView(board, 'duplicates').map(row => row.id), ['3', '6']);
  assert.equal(firstOpenView({ lines: [line('2', { state: 'done' })], receipts: [] }), 'done');
});

test('choosing a receipt shows the closest amount and date first', () => {
  const rows = [receipt('far', { amount: 90 }), receipt('near', { amount: 41 }), receipt('later', { date: '2026-10-20' }), receipt('same'), receipt('cad', { currency: 'CAD' }), receipt('in', { type: 'refund' })];
  assert.deepEqual(closest(line('1'), rows).map(row => row.id), ['same', 'later', 'near', 'far']);
  assert.deepEqual(closest(line('1'), rows, '90.00').map(row => row.id), ['far']);
  assert.deepEqual(closest(line('1', { type: 'income' }), rows).map(row => row.id), ['in']);
});

test('progress never shows 100% while a line is left', () => {
  assert.deepEqual(progress({ total: 1000, done: 999 }), { total: 1000, done: 999, left: 1, percent: 99 });
  assert.deepEqual(progress(), { total: 0, done: 0, left: 0, percent: 0 });
  assert.deepEqual([fileSize(500), fileSize(43 * 1024 ** 2), fileSize(1.5 * 1024 ** 3)], ['1 KB', '43 MB', '1.5 GB']);
});

test('last year stays in front through April, when its taxes are due', () => {
  assert.deepEqual(['2026-12-30', '2027-01-02', '2027-04-30', '2027-05-01'].map(booksYear), [2026, 2026, 2026, 2027]);
});

test('an AI suggestion sends every receipt it names, and only checkable lines are counted', () => {
  assert.deepEqual(confirmItem({ id: '1', suggestion: { kind: 'receipt', id: '8', receiptIds: ['8', '9'], ai: 'likely', difference: 2 } }, 'Supplies'), { action: 'receipt', lineId: '1', receiptIds: ['8', '9'], allowDifference: true, category: 'Supplies' });
  const lines = [{ id: '1', aiReceipts: ['8'] }, { id: '2', aiReceipts: [], aiChecked: true }, { id: '3', aiReceipts: [], aiChecked: false }];
  assert.deepEqual(aiStatus(lines).ready.map(line => line.id), ['1']);
  assert.match(aiStatus(lines, ['2']).hint, /already checked/);
  assert.match(aiStatus(lines, ['3']).hint, /No extra receipts/);
  assert.match(aiResult(12, 4), /12 lines and found a possible receipt for 4/);
  assert.match(aiResult(1, 0), /1 line and found no receipts/);
});
