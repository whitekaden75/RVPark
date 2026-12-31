import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import vm from "node:vm";
import { getCardPrice, roundCurrency } from "./reservation-pricing.js";
import { bankFeePolicy, bankPaymentAmounts, paymentLinkAmounts, officePaymentNotice, officeTotal } from './bank-processing-fees.js';

const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");

function routesFor(link, balances = { bankAmount: 0, cardAmount: 0 }, reservationOverrides = {}) {
  const handlers = {}, sessions = [], records = [];
  const reservation = { id: 42, status: "active", first_name: "Test", last_name: "Guest",
    email: "guest@example.com", siteStays: [], ...reservationOverrides };
  const start = source.indexOf('app.get("/api/guest/payment-links/:token",');
  const end = source.indexOf('\napp.post("/api/guest/reservations/:id/bank-checkouts",', start);
  vm.runInContext(source.slice(start, end), vm.createContext({
    app: { get: (_path, handler) => { handlers.get = handler; }, post: (_path, handler) => { handlers.post = handler; } },
    readGuestPaymentLinkToken: () => link,
    ensureStripeConfigured: () => true,
    syncOpenStripePayments: async () => {},
    fetchReservationDetails: async () => reservation,
    getRemainingBalancePaymentAmounts: () => balances,
    hasPaymentDueForReservation: () => balances.bankAmount > 0,
    getCardPrice, paymentLinkAmounts, officePaymentNotice, toAmountCents: amount => Math.round(Number(amount) * 100),
    allowedClientOrigins: ["https://park.example"],
    pool: { query: async (_sql, values) => { if (values) records.push(values); } },
    stripe: { checkout: { sessions: { create: async options => {
      sessions.push(options);
      return { id: `cs_${sessions.length}`, url: "https://checkout.stripe.com/test", currency: "usd", payment_status: "unpaid" };
    } } } }
  }));
  async function call(method, paymentMethod = "card", extraBody = {}, expectedStatus = 200) {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await handlers[method]({ params: { token: "signed-test-link" }, body: { paymentMethod, baseUrl: "https://park.example", ...extraBody } }, response);
    assert.equal(response.statusCode, expectedStatus, response.body?.message);
    return response.body;
  }
  return { call, sessions, records };
}

test("existing custom-amount links show the 3% card price rounded up to .99 and charge that same amount", async () => {
  for (const [bankAmount, cardAmount] of [[75, 77.99], [900, 927.99], [1000, 1030.99], [123.45, 127.99]]) {
    const { call, sessions, records } = routesFor({ reservationId: 42, customAmount: bankAmount });
    const page = await call("get");
    assert.equal(page.bankAmount, bankAmount); assert.equal(page.cardAmount, cardAmount);
    const card = await call("post", "card");
    assert.match(sessions.at(-1).success_url, /&session_id=\{CHECKOUT_SESSION_ID\}$/);
    assert.equal(Number(card.amount), cardAmount);
    assert.equal(sessions.at(-1).line_items[0].price_data.unit_amount, Math.round(cardAmount * 100));
    assert.equal(records.at(-1)[2], Math.round(cardAmount * 100));
    await call("post", "bank");
    assert.equal(sessions.at(-1).line_items[0].price_data.unit_amount, Math.round(bankAmount * 100));
  }
});

test("explicit nightly card quotes and balance-based links retain their existing prices without another markup", async () => {
  for (const link of [
    { reservationId: 42, customAmount: 150, customCardAmount: 155.98 },
    { reservationId: 42 }
  ]) {
    const { call, sessions } = routesFor(link, { bankAmount: 150, cardAmount: 155.98 });
    assert.equal((await call("get")).cardAmount, 155.98);
    await call("post", "card");
    assert.equal(sessions[0].line_items[0].price_data.unit_amount, 15598);
  }
});

test("bank-only monthly tokens omit card pricing while supplied nightly quotes stay intact", () => {
  const start = source.indexOf("function createGuestPaymentLinkToken(");
  const end = source.indexOf("\nfunction readGuestPaymentLinkToken", start);
  const context = vm.createContext({
    randomBytes, roundCurrency, getCardPrice, guestAuthSecret: "test-secret",
    encodeTokenPayload: payload => Buffer.from(JSON.stringify(payload)).toString("base64url"),
    signTokenPayload: () => "test-signature"
  });
  vm.runInContext(`${source.slice(start, end)}\nthis.create = createGuestPaymentLinkToken;`, context);
  const payload = (...args) => JSON.parse(Buffer.from(context.create(...args).split(".")[0], "base64url").toString());
  const monthly = payload(42, 900, "Monthly rent", null, null, true);
  assert.equal(monthly.customAmount, 900); assert.equal(monthly.customCardAmount, undefined); assert.equal(monthly.bankOnly,true);
  assert.equal(payload(42, 150, "Two nights", 155.98).customCardAmount, 155.98);
  const balance = payload(42);
  assert.equal(balance.customAmount, undefined); assert.equal(balance.customCardAmount, undefined);
  assert.deepEqual(payload(42, 725.94, 'Monthly rent', null, bankFeePolicy({})).bankFeePolicy, bankFeePolicy({}));
});

test('monthly bank-only ACH quotes itemize the fee and require acceptance before checkout', async () => {
  const { call, sessions, records } = routesFor({ reservationId: 42, customAmount: 725.94, bankFeePolicy: bankFeePolicy({}), bankOnly:true });
  const page = await call('get');
  assert.equal(page.cashAmount, 725.94); assert.equal(page.bankProcessingFee, 5); assert.equal(page.bankAmount, 730.94);
  assert.equal(page.bankOnly,true); assert.equal(page.cardAmount,null);
  assert.match(page.officePaymentNotice, /Cash and check.*office.*no processing fee/);
  await call('post', 'bank', {}, 400);
  await call('post', 'bank', { bankProcessingFeeAccepted: true, bankProcessingFeeCents: 499 }, 400);
  assert.equal(sessions.length, 0);
  const bank = await call('post', 'bank', { bankProcessingFeeAccepted: true, bankProcessingFeeCents: 500 });
  assert.equal(bank.amount, '730.94'); assert.equal(bank.bankProcessingFee, '5.00');
  assert.deepEqual(Array.from(sessions[0].line_items, row => row.price_data.unit_amount), [72594,500]);
  assert.equal(sessions[0].metadata.bank_processing_fee_cents, '500');
  assert.equal(sessions[0].payment_intent_data.metadata.principal_amount_cents, '72594');
  assert.match(sessions[0].custom_text.submit.message, /Cash and check.*no processing fee/);
  assert.equal(records[0][8], 500); assert.equal(JSON.parse(records[0][9]).version, 'ach-processing-v1');
  await call('post', 'card', {}, 400);
  assert.equal(sessions.length,1); assert.equal(records.length,1);
});

function linkGenerator(reservationOverrides = {}) {
  const start = source.indexOf('app.post("/api/reservations/:id/payment-links",');
  const end = source.indexOf('\napp.post("/api/reservations/:id/payment-intents",', start);
  let handler, tokenArgs;
  vm.runInNewContext(source.slice(start,end), {
    app: { post: (_,fn) => { handler=fn; } }, ensureStripeConfigured: () => true, guestAuthSecret: 'test',
    allowedClientOrigins: ['https://park.example'], syncOpenStripePayments: async () => {},
    fetchReservationDetails: async () => ({ id:42,status:'active',siteStays:[], ...reservationOverrides }),
    getRemainingBalancePaymentAmounts: () => ({bankAmount:25,cardAmount:25.99}),
    roundCurrency,getCardPrice,bankFeePolicy: () => bankFeePolicy({}),bankPaymentAmounts,officePaymentNotice,officeTotal,
    toAmountCents: amount => Math.round(Number(amount)*100),
    pool: {query: async () => ({rows:[]})}, createGuestPaymentLinkToken: (...args) => {tokenArgs=args;return 'signed';}
  });
  return async body => {
    const res = { code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;} };
    await handler({ params:{id:42},body:{baseUrl:'https://park.example',customAmount:'725.94',description:'Payment',...body} },res);
    return {res,tokenArgs};
  };
}

test('only the monthly billing action creates bank-only links, independent of booking classification', async () => {
  for (const fields of [{billing_mode:'standard'}, {billing_mode:'monthly'}, {reservation_term:'yearly'},
    {monthly_classification:true}, {siteStays:[{numberOfNights:30}]}]) {
    for (const paymentPurpose of ['monthly','booking',undefined]) {
      const monthly = paymentPurpose === 'monthly';
      const {res,tokenArgs} = await linkGenerator(fields)({paymentPurpose});
      assert.equal(res.code,200,res.body?.message); assert.equal(res.body.cashAmount,'725.94');
      assert.equal(res.body.bankAmount,monthly ? '730.94' : '725.94');
      assert.equal(res.body.bankProcessingFee,monthly ? '5.00' : '0.00');
      assert.equal(res.body.bankOnly,monthly);
      assert.equal(res.body.officeAmount,monthly ? '726.00' : '725.94');
      assert.equal(tokenArgs[6],monthly ? 726 : null);
      assert.equal(res.body.cardAmount,monthly ? null : '747.99');
      assert.equal(tokenArgs[1],725.94);
      assert.equal(tokenArgs[4]?.version,monthly ? 'ach-processing-v1' : undefined);
      assert.equal(tokenArgs[5],monthly);
    }
  }
});

test('booking links collect the exact entered amount above the balance for bank and card', async () => {
  const {res,tokenArgs} = await linkGenerator({billing_mode:'monthly'})({paymentPurpose:'booking',customAmount:'349.00',customCardAmount:'349.00'});
  assert.equal(res.code,200,res.body?.message);
  assert.equal(res.body.bankAmount,'349.00'); assert.equal(res.body.cardAmount,'349.00');
  assert.equal(res.body.bankProcessingFee,'0.00'); assert.equal(tokenArgs[3],349);
  const {call,sessions} = routesFor({reservationId:42,customAmount:349,customCardAmount:349},{bankAmount:0,cardAmount:0},{billing_mode:'monthly'});
  assert.equal((await call('get')).paymentComplete,false);
  for (const method of ['bank','card']) {
    await call('post',method);
    assert.equal(sessions.at(-1).line_items[0].price_data.unit_amount,34900);
  }
});

test('monthly cash/check totals round to the nearest dollar while the bank debit stays exact', () => {
  assert.deepEqual([800.94, 800.49, 800.5, 712.37, 600, 0.2].map(officeTotal), [801, 800, 801, 712, 600, 1]);
  const link = { reservationId: 42, customAmount: 712.37, bankOnly: true, bankFeePolicy: bankFeePolicy({}) };
  const rounded = paymentLinkAmounts({ ...link, officeAmount: 712 }, {});
  assert.equal(rounded.officeAmount, 712); assert.equal(rounded.cashAmount, 712.37); assert.equal(rounded.bankAmount, 717.37);
  assert.equal(paymentLinkAmounts(link, {}).officeAmount, 712.37, 'already sent links keep their quoted office amount');
});

test('invalid custom amounts cannot silently fall back to a reservation balance', async () => {
  for (const field of ['customAmount','customCardAmount']) for (const amount of [0,'',-1,'invalid',Infinity,0.001]) {
    const {res,tokenArgs} = await linkGenerator()({[field]:amount});
    assert.equal(res.code,400); assert.equal(tokenArgs,undefined);
  }
});

test('booking links allow card checkout for monthly and yearly accounts while signed monthly restrictions persist', async () => {
  for (const fields of [{billing_mode:'monthly'},{reservation_term:'yearly'},{monthly_classification:true}, {siteStays:[{numberOfNights:30}]}]) {
    for (const bankOnly of [false,true]) {
      const { call,sessions } = routesFor({reservationId:42,customAmount:725.94,customCardAmount:747.99,bankOnly},undefined,fields);
      const page = await call('get');
      assert.equal(page.bankOnly,bankOnly); assert.equal(page.cardAmount,bankOnly ? null : 747.99);
      await call('post','card',{},bankOnly ? 400 : 200);
      assert.equal(sessions.length,bankOnly ? 0 : 1);
      await call('post','bank');
      assert.deepEqual(Array.from(sessions.at(-1).payment_method_types),['us_bank_account']);
    }
  }
});
