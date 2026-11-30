import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { resolveStripePayment, loadBankPaymentStatuses } from './bank-payment-status.js';
import { paymentCreditAmounts } from './bank-processing-fees.js';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
const declaration = name => {
  const start = source.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
};
const intent = status => ({ id: 'pi_bank', status, amount: 12500, amount_received: status === 'succeeded' ? 12500 : 0,
  payment_method_types: ['us_bank_account'], payment_method: { type: 'us_bank_account' } });
const session = { id: 'cs_bank', mode: 'payment', status: 'complete', payment_status: 'unpaid',
  payment_intent: 'pi_bank', payment_method_types: ['us_bank_account'] };
function fixture(publicBooking = false) {
  const state = { status: 'processing', paid: 0, events: [], records: [], checkout: publicBooking ? {
    id: 7, site_id: 4, amount_cents: 12500, payment_method_type: 'us_bank_account',
    booking_payload: { firstName: 'Test', lastName: 'Guest', phoneNumber: '5551234567',
      arrivalDate: '2026-11-22', leaveDate: '2026-11-24', discounts: [] }
  } : null };
  const record = { id: 3, reservation_id: 42, amount_cents: 12500, payment_status: 'unpaid',
    stripe_checkout_session_id: 'cs_bank', stripe_payment_intent_id: 'pi_bank' };
  const client = { release() {}, query: async (sql, values = []) => {
    let rows = [];
    if (sql.includes('SELECT') && sql.includes('FROM public_booking_checkouts')) rows = state.checkout ? [state.checkout] : [];
    else if (sql.includes('SELECT') && sql.includes('FROM stripe_payment_records')) rows = [{ ...record }];
    else if (sql.includes('SELECT') && sql.includes('FROM customers')) rows = [{ id: 1 }];
    else if (sql.includes('INSERT INTO reservations')) { state.paid = values[11]; rows = [{ id: 42 }]; }
    else if (sql.includes('INSERT INTO stripe_payment_records')) { state.records.push({ sql, values }); record.payment_status = values[14]; rows = [{ id: 3 }]; }
    else if (sql.includes('UPDATE reservations') && sql.includes('amount_paid')) state.paid += values[1];
    else if (sql.includes('UPDATE stripe_payment_records')) record.payment_status = values[3];
    else if (sql.includes('UPDATE public_booking_checkouts') && sql.includes('reservation_id = $3')) state.checkout.reservation_id = values[2];
    return { rows, rowCount: rows.length };
  } };
  const pool = { connect: async () => client, query: client.query };
  const stripe = { paymentIntents: { retrieve: async () => intent(state.status) },
    checkout: { sessions: { retrieve: async () => ({ ...session, payment_intent: intent(state.status) }) } } };
  const api = vm.runInNewContext(['applyStripePaymentSettlement', 'applyStripePaymentStateUpdate',
    'handleStripeWebhookEvent', 'finalizePublicBookingCheckout', 'syncOpenStripePayments'].map(declaration).join('\n') +
    '\n({ handleStripeWebhookEvent, finalizePublicBookingCheckout, syncOpenStripePayments })', {
    pool, stripe, resolveStripePayment, paymentCreditAmounts, console, getStripeEventTimestamp: () => new Date().toISOString(),
    redirectMergedPaymentRecord: async () => {},
    findStripePaymentRecordForUpdate: async () => ({ ...record }),
    insertReservationPaymentEvent: async (_db, event) => state.events.push(event),
    savedPaymentMethods: { completeSession: async () => null },
    terminalCardStorage: { refresh: async () => {} },
    shouldFinalizePublicBookingCheckout: () => true, findReservationOverlap: async () => null,
    normalizeRequestedDiscounts: value => value, publicBookingTermsVersion: 'test'
  });
  return { api, state, record, client,
    send: (type, object) => api.handleStripeWebhookEvent({ type, id: 'evt_test', data: { object } }) };
}

test('actual processing creates a pending bank state; verification and open checkout do not', async () => {
  for (const [status, expected] of [['processing', 'processing'], ['requires_action', 'unpaid'],
    ['requires_payment_method', 'failed'], ['succeeded', 'paid']]) {
    const result = await resolveStripePayment({ paymentIntents: { retrieve: async () => intent(status) } }, { session });
    assert.equal(result.status, expected);
    assert.equal(result.methodType, 'us_bank_account');
  }
  assert.equal((await resolveStripePayment({}, { session: { status: 'open', payment_status: 'unpaid' } })).status, 'unpaid');
});

test('bank payment display uses a single batch and normalizes bigint IDs', async () => {
  const result = await loadBankPaymentStatuses({ query: async (sql, params) => {
    assert.deepEqual(params, [[42, 43]]);
    assert.match(sql, /stripe_payment_method_type = 'us_bank_account'/);
    return { rows: [{ id: 3, reservation_id: '42', amount_cents: 12500, payment_status: 'processing' },
      { id: 4, reservation_id: 43, amount_cents: 5000, payment_status: 'failed' }] };
  } }, [42, 43]);
  assert.equal(result.get('42')[0].status, 'pending');
  assert.equal(result.get('42')[0].amount, 125);
  assert.equal(result.get('43')[0].status, 'failed');
});

test('completed bank checkout is pending; approval credits once and late events cannot undo it', async () => {
  const f = fixture();
  assert.equal((await f.send('checkout.session.completed', session)).updatedReservationId, 42);
  assert.equal(f.record.payment_status, 'processing');
  assert.equal(f.state.paid, 0);
  assert.equal(f.state.events.length, 0);
  await f.send('payment_intent.processing', intent('processing'));
  await f.send('payment_intent.succeeded', intent('succeeded'));
  await f.send('checkout.session.async_payment_succeeded', { ...session, payment_status: 'paid' });
  await f.send('payment_intent.processing', intent('processing'));
  await f.send('payment_intent.payment_failed', intent('requires_payment_method'));
  assert.equal(f.state.paid, 125);
  assert.equal(f.state.events.length, 1);
  assert.equal(f.record.payment_status, 'paid');
});

test('failure clears pending without credit and cannot be hidden by a late processing event', async () => {
  const f = fixture();
  await f.send('payment_intent.processing', intent('processing'));
  await f.send('payment_intent.payment_failed', intent('requires_payment_method'));
  await f.send('payment_intent.processing', intent('processing'));
  assert.equal(f.record.payment_status, 'failed');
  assert.equal(f.state.paid, 0);
  assert.equal(f.state.events.length, 0);
});

test('a cleared bank fee is retained in Stripe records but never counted as rent credit, including webhook retries', async () => {
  const f = fixture();
  f.record.bank_processing_fee_cents = 100;
  await f.send('checkout.session.completed', session);
  assert.equal(f.state.paid, 0);
  await f.send('payment_intent.succeeded', intent('succeeded'));
  await f.send('checkout.session.async_payment_succeeded', { ...session, payment_status: 'paid' });
  assert.equal(f.state.paid, 124); assert.equal(f.state.events.length, 1);
  assert.equal(f.state.events[0].amount, 124);
  assert.match(f.state.events[0].note, /Bank processing fee: \$1\.00\. Total paid: \$125\.00/);
  assert.equal(f.record.bank_processing_fee_cents, 100);
});

test('read synchronization recovers missed processing, failure and success without double credit', async () => {
  const f = fixture();
  await f.api.syncOpenStripePayments();
  assert.equal(f.record.payment_status, 'processing');
  assert.equal(f.state.paid, 0);
  f.state.status = 'requires_payment_method';
  await f.api.syncOpenStripePayments();
  assert.equal(f.record.payment_status, 'failed');
  f.state.status = 'succeeded';
  await f.api.syncOpenStripePayments();
  await f.api.syncOpenStripePayments();
  assert.equal(f.state.paid, 125);
  assert.equal(f.state.events.length, 1);
});

test('public bank bookings appear immediately with a pending deposit and then settle once', async () => {
  const f = fixture(true);
  await f.api.finalizePublicBookingCheckout(f.client, f.state.checkout, session);
  assert.equal(f.state.checkout.reservation_id, 42);
  assert.equal(f.state.paid, 0);
  assert.equal(f.state.events.length, 0);
  assert.equal(f.state.records[0].values[14], 'processing');
  await f.send('checkout.session.async_payment_succeeded', { ...session, payment_status: 'paid' });
  await f.send('payment_intent.succeeded', intent('succeeded'));
  assert.equal(f.state.paid, 125);
  assert.equal(f.state.events.length, 1);
});

test('public bank failure updates its payment record while keeping the booking for office follow-up', async () => {
  const f = fixture(true);
  await f.api.finalizePublicBookingCheckout(f.client, f.state.checkout, session);
  await f.send('checkout.session.async_payment_failed', session);
  assert.equal(f.record.payment_status, 'failed');
  assert.equal(f.state.checkout.reservation_id, 42);
  assert.equal(f.state.paid, 0);
});

test('bank verification alone does not create a public reservation', async () => {
  const f = fixture(true);
  f.state.status = 'requires_action';
  assert.equal(await f.api.finalizePublicBookingCheckout(f.client, f.state.checkout, session), null);
  assert.equal(f.state.records.length, 0);
});
