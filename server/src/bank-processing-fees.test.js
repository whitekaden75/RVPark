import test from 'node:test';
import assert from 'node:assert/strict';
import { bankFeePolicy, bankPaymentAmounts, paymentCreditAmounts } from './bank-processing-fees.js';

test('ACH fee equals the configured processing cost on the full debit, with whole-cent rounding and a cap', () => {
  const policy = bankFeePolicy({});
  for (const amount of [0,0.01,1,20,100,123.45,624,625,725.94,900,10000]) {
    const quote = bankPaymentAmounts(amount, policy);
    const gross = Math.round(quote.bankAmount * 100), fee = Math.round(quote.bankProcessingFee * 100);
    assert.equal(fee, Math.min(500, Math.round(gross * 80 / 10000)));
    assert.equal(gross-fee, Math.round(amount*100));
  }
  assert.equal(bankPaymentAmounts(100, policy).bankProcessingFee, 0.81);
  assert.equal(bankPaymentAmounts(725.94, policy).bankAmount, 730.94);
  assert.equal(bankPaymentAmounts(725.94).bankProcessingFee, 0);
});

test('pricing is configurable and disabling fees leaves cash and bank totals equal', () => {
  const custom = bankFeePolicy({ STRIPE_ACH_FEE_BASIS_POINTS: '50', STRIPE_ACH_FEE_CAP_CENTS: '300' });
  assert.equal(bankPaymentAmounts(900, custom).bankProcessingFee, 3);
  assert.equal(bankFeePolicy({ MONTHLY_ACH_PROCESSING_FEE_ENABLED: 'false' }), null);
  for (const env of [{ STRIPE_ACH_FEE_BASIS_POINTS: 'bad' }, { STRIPE_ACH_FEE_BASIS_POINTS: '-1' }, { STRIPE_ACH_FEE_CAP_CENTS: '1.5' }]) {
    assert.throws(() => bankFeePolicy(env), /Configure/);
  }
  assert.throws(() => bankPaymentAmounts(-1), /Invalid/);
});

test('payment credit separates the fee from gross receipts and rejects corrupt records', () => {
  assert.deepEqual(paymentCreditAmounts({ amount_cents: 73094, bank_processing_fee_cents: 500 }),
    { principalCents: 72594, feeCents: 500, grossCents: 73094 });
  assert.equal(paymentCreditAmounts({ amount_cents: 10000 }).principalCents, 10000);
  assert.throws(() => paymentCreditAmounts({ amount_cents: 500, bank_processing_fee_cents: 500 }), /Invalid/);
});
