import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentMonthKey, staysInMonth, trackerCell, trackerMonths } from './monthly-payment-tracker.js';

const reservation = { id: 42, siteStays: [{ arrival_date: '2026-10-15', leave_date: '2027-01-01' }] };
test('month checklist uses exclusive departures and keeps calendar years separate', () => {
  assert.equal(staysInMonth(reservation, '2026-09'), false);
  assert.equal(staysInMonth(reservation, '2026-10'), true);
  assert.equal(staysInMonth(reservation, '2026-12'), true);
  assert.equal(staysInMonth(reservation, '2027-01'), false);
  assert.equal(trackerMonths(2027).length, 12);
  assert.equal(trackerMonths(2027).at(-1), '2027-12');
});
test('partial receipts and reopened months are never inferred paid; advance assigned receipts remain visible', () => {
  const key = paymentMonthKey('42', '2026-11');
  const payments = new Map([[key, { amount: 350, paymentCount: 2 }]]);
  assert.deepEqual(trackerCell(reservation, '2026-11', new Map(), payments), {
    paid: false, updatedAt: null, amount: 350, paymentCount: 2, applicable: true
  });
  const statuses = new Map([[key, { paid: true, updatedAt: 'v1' }]]);
  assert.equal(trackerCell(reservation, '2026-11', statuses, payments).paid, true);
  statuses.set(key, { paid: false, updatedAt: 'v2' });
  assert.equal(trackerCell(reservation, '2026-11', statuses, payments).paid, false);
  assert.equal(trackerCell(reservation, '2026-12', statuses, payments).paid, false);
  payments.set(paymentMonthKey(42, '2027-01'), { amount: 600, paymentCount: 1 });
  assert.equal(trackerCell(reservation, '2027-01', statuses, payments).applicable, true);
});
