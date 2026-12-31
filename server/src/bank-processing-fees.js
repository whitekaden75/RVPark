import { getCardPrice } from './reservation-pricing.js';

export const bankFeeVersion = 'ach-processing-v1';
export const officePaymentNotice = 'Cash and check are accepted in our office with no processing fee.';

export function bankFeePolicy(env = process.env) {
  if (env.MONTHLY_ACH_PROCESSING_FEE_ENABLED === 'false') return null;
  const basisPoints = Number(env.STRIPE_ACH_FEE_BASIS_POINTS ?? 80);
  const capCents = Number(env.STRIPE_ACH_FEE_CAP_CENTS ?? 500);
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints >= 10000
    || !Number.isSafeInteger(capCents) || capCents < 0 || capCents > 99999999) {
    throw new Error('Configure STRIPE_ACH_FEE_BASIS_POINTS and STRIPE_ACH_FEE_CAP_CENTS to match the actual Stripe ACH pricing.');
  }
  return { version: bankFeeVersion, basisPoints, capCents };
}

// Monthly cash/check totals are whole dollars. The bank debit stays exact.
export function officeTotal(amount) {
  return Math.max(1, Math.round(Math.round(Number(amount) * 100) / 100));
}

export function bankPaymentAmounts(amount, policy = null) {
  const cashCents = Math.round(Number(amount) * 100);
  if (!Number.isSafeInteger(cashCents) || cashCents < 0) throw new Error('Invalid payment amount.');
  let feeCents = 0;
  if (policy) {
    if (policy.version !== bankFeeVersion) throw new Error('This bank fee quote is no longer supported. Please request a new payment link.');
    const validated = bankFeePolicy({ STRIPE_ACH_FEE_BASIS_POINTS: policy.basisPoints, STRIPE_ACH_FEE_CAP_CENTS: policy.capCents });
    // The processor charges on the full debit, including the pass-through fee.
    // Solve in whole cents so the collected fee equals the configured cost.
    for (let i = 0; i < 10000; i++) {
      const next = Math.min(validated.capCents, Math.round((cashCents + feeCents) * validated.basisPoints / 10000));
      if (next === feeCents) break;
      feeCents = next;
      if (i === 9999) throw new Error('Unable to calculate the bank processing fee.');
    }
  }
  return { cashAmount: cashCents / 100, bankProcessingFee: feeCents / 100, bankAmount: (cashCents + feeCents) / 100 };
}

export function paymentLinkAmounts(link, remaining) {
  const principal = link.customAmount || remaining.bankAmount;
  const amounts = bankPaymentAmounts(principal, link.bankFeePolicy || null);
  // Links sent before rounding keep the exact office amount they quoted.
  return { ...amounts, officeAmount: link.officeAmount || amounts.cashAmount,
    cardAmount: link.bankOnly ? null : link.customCardAmount || (link.customAmount ? getCardPrice(link.customAmount) : remaining.cardAmount) };
}

export function paymentCreditAmounts(record) {
  const grossCents = Number(record.amount_cents);
  const feeCents = Number(record.bank_processing_fee_cents || 0);
  if (!Number.isSafeInteger(grossCents) || !Number.isSafeInteger(feeCents) || feeCents < 0 || feeCents >= grossCents) {
    throw new Error('Invalid bank processing fee record.');
  }
  return { principalCents: grossCents - feeCents, feeCents, grossCents };
}
