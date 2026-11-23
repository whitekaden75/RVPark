import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingBankAmount } from './bank-payment-status.js';

test('only pending bank payments contribute to the displayed amount', () => {
  assert.equal(pendingBankAmount({ bankPayments: [
    { status: 'pending', amount: '125.10' }, { status: 'pending', amount: 0.2 },
    { status: 'failed', amount: 500 }, { status: 'paid', amount: 1000 }
  ] }), 125.3);
  assert.equal(pendingBankAmount({}), 0);
  assert.equal(pendingBankAmount(null), 0);
});
