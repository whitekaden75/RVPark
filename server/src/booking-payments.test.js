import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');

function officePayments(reservationOverrides = {}, failLedger = false) {
  let handler;
  const queries = [], events = [];
  const reservation = { id: 42, status: 'active', bankRemainingBalance: 0, cardRemainingBalance: 0, amountPaid: 100, ...reservationOverrides };
  const client = { query: async (sql, values) => { queries.push({sql, values}); }, release() {} };
  const start = source.indexOf('app.post("/api/reservations/:id/record-payment",');
  const end = source.indexOf('\napp.delete("/api/reservation-payment-events/:id",', start);
  vm.runInNewContext(source.slice(start, end), {
    app: {post: (_, fn) => { handler = fn; }},
    toPriceNumber: value => value === '' || !Number.isFinite(Number(value)) ? null : Number(value),
    fetchReservationDetails: async () => reservation,
    pool: {connect: async () => client},
    insertReservationPaymentEvent: async (_client, event) => {
      if (failLedger) throw new Error('Ledger unavailable');
      events.push(event);
    },
  });
  return {queries, events, call: async body => {
    const res = {code:200, status(code) {this.code=code;return this;}, json(body) {this.body=body;return this;}};
    await handler({params:{id:42},body:{priceType:'bank',...body}},res);
    return res;
  }};
}

test('cash and check record the entered amount above a zero or partial balance without replacing pricing', async () => {
  for (const balance of [0,25]) for (const tenderType of ['cash','check']) {
    const f = officePayments({bankRemainingBalance:balance});
    const res = await f.call({amount:'349.00',tenderType,checkNumber:tenderType === 'check' ? '0012' : ''});
    assert.equal(res.code,200,res.body?.message);
    assert.equal(f.events.length,1); assert.equal(f.events[0].amount,349);
    assert.match(f.events[0].note,new RegExp(`Tender: ${tenderType}`));
    if (tenderType === 'check') assert.match(f.events[0].note,/Check number: 0012/);
    const update = f.queries.find(row => row.sql.includes('UPDATE reservations'));
    assert.equal(update.values[1],349);
    assert.match(update.sql,/amount_paid = COALESCE\(amount_paid, 0\) \+ \$2/);
    assert.doesNotMatch(update.sql,/total_price|manual_charges|billing_mode/);
    assert.equal(f.queries.at(-1).sql,'COMMIT');
  }
});

test('invalid amounts, missing check numbers, canceled bookings and ledger errors do not report a payment', async () => {
  for (const body of [{amount:0},{amount:-1},{amount:'invalid'},{amount:349,tenderType:'check'}]) {
    const f=officePayments(); assert.equal((await f.call(body)).code,400);
    assert.equal(f.queries.length,0); assert.equal(f.events.length,0);
  }
  const canceled=officePayments({status:'canceled'});
  assert.equal((await canceled.call({amount:349,tenderType:'cash'})).code,400);
  assert.equal(canceled.queries.length,0);
  const failing=officePayments({},true);
  assert.equal((await failing.call({amount:349,tenderType:'cash'})).code,500);
  assert.equal(failing.queries.at(-1).sql,'ROLLBACK');
});
