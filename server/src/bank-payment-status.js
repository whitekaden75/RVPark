// A completed Checkout is not proof that an ACH debit has cleared.
export async function resolveStripePayment(stripe, { session = null, paymentIntent = null }) {
  if (!paymentIntent && session?.payment_intent) {
    paymentIntent = typeof session.payment_intent === 'object' ? session.payment_intent
      : await stripe.paymentIntents.retrieve(session.payment_intent, { expand: ['payment_method'] });
  }
  const methodType = paymentIntent?.payment_method?.type ||
    (paymentIntent?.payment_method_types?.length === 1 ? paymentIntent.payment_method_types[0] : null) ||
    (session?.payment_method_types?.length === 1 ? session.payment_method_types[0] : null);
  const status = paymentIntent?.status === 'succeeded' || session?.payment_status === 'paid' ? 'paid'
    : paymentIntent?.status === 'processing' ? 'processing'
    : ['requires_payment_method', 'canceled'].includes(paymentIntent?.status) ? 'failed'
    : session?.status === 'expired' ? 'expired' : 'unpaid';
  return { paymentIntent, methodType, status };
}

export async function loadBankPaymentStatuses(queryable, reservationIds) {
  const result = await queryable.query(`
    SELECT id, reservation_id, amount_cents, payment_status, created_at
    FROM stripe_payment_records
    WHERE reservation_id = ANY($1::bigint[])
      AND stripe_payment_method_type = 'us_bank_account'
      AND payment_status IN ('processing', 'failed')
    ORDER BY created_at DESC, id DESC
  `, [reservationIds]);
  const byReservation = new Map();
  for (const row of result.rows) {
    const key = String(row.reservation_id);
    const rows = byReservation.get(key) || [];
    rows.push({ id: row.id, amount: Number(row.amount_cents) / 100,
      status: row.payment_status === 'failed' ? 'failed' : 'pending',
      paymentMethod: 'connected_bank_account', submittedAt: row.created_at });
    byReservation.set(key, rows);
  }
  return byReservation;
}
