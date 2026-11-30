import { loadBankPaymentStatuses } from "./bank-payment-status.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { applyBookedPricing, createBookingPricingQuote, loadBookedPricing } from "./booking-pricing.js";
import { applyBalanceWaiver } from "./pricing-waivers.js";
import { loadMonthlyBilling, withMonthlyBilling } from './monthly-billing.js';
import {
  buildBillingSummary, buildPricingRuleLookup, calculateChargeableNights,
  getCardPrice, getPricingForSiteAndNights, sumReservationTotals, getComplimentaryNightDates
} from "./reservation-pricing.js";

const reservation = {
  id: 42, billing_mode: "standard", reservation_term: "standard",
  payment_method: "card", requested_discounts: [], deposit_amount: 77.99,
  amount_paid: 77.99, total_price: null, pricing_category_override: null
};
const stay = {
  site_id: 4, river_category: null, is_big_rig: false,
  arrival_date: "2026-10-09", leave_date: "2026-10-11"
};
const prices = (normalPrice = 65, discountPrice = 55) => buildPricingRuleLookup([
  { site_category: "off_river_small_rig", number_of_days: 1, normal_price: normalPrice, discount_price: discountPrice }
]);
const priceStay = (segment = stay, lookup = prices()) => ({
  ...segment,
  ...getPricingForSiteAndNights(segment,
    (Date.parse(`${segment.leave_date}T00:00:00Z`) - Date.parse(`${segment.arrival_date}T00:00:00Z`)) / 86400000,
    lookup)
});
const booking = (overrides = {}) => ({
  reservation_id: 42, site_id: 4, arrival_date: stay.arrival_date, leave_date: stay.leave_date,
  booked_site_category: "off_river_small_rig",
  pricing_payload: { baseTotalPrice: 150, totalPrice: 155.98, paymentMethod: "card", discounts: [], ...overrides }
});
const summarize = (row = reservation, source = booking(), segments = [priceStay()], events) => {
  const siteStays = applyBookedPricing(row, segments, source);
  const totals = sumReservationTotals(siteStays);
  return { siteStays, totals, ...buildBillingSummary(row, totals,
    events ?? [{ amount: row.amount_paid, note: `Stripe deposit. Price type: ${row.payment_method}` }]) };
};

test("regular-price online booking retains $75 plus the card price at check-in", () => {
  const bill = summarize();
  assert.equal(bill.bankDailyPrice, 75);
  assert.equal(bill.cardDailyPrice, 77.99);
  assert.equal(bill.bankRemainingBalance, 75);
  assert.equal(bill.cardRemainingBalance, 77.99);
  assert.equal(bill.remainingBalance, 77.99);
  assert.equal(bill.paidChargeableNights, 1);
  assert.equal(bill.unpaidStayNights, 1);
  assert.equal(bill.bankTotalPrice, 150);
  assert.equal(bill.cardTotalPrice, 155.98);
  assert.equal(bill.requiredDepositAmount, 75);
  assert.equal(bill.requiredCardDepositAmount, 77.99);
  assert.deepEqual(bill.requestedDiscounts, []);
  assert.deepEqual(bill.cardPaymentOptions, [{ nights: 1, amount: 77.99 }]);
});

test("an unselected $65 discount is not silently applied", () => {
  const bill = summarize(reservation, booking(), [priceStay(stay, prices(75, 65))]);
  assert.equal(bill.bankDailyPrice, 75);
  assert.equal(bill.cardRemainingBalance, 77.99);
  assert.equal(bill.totals.discountPrice, 130); // Still available for an intentional admin choice.
});

test("selected discounted online price also survives later rate changes", () => {
  const bill = summarize({ ...reservation, requested_discounts: ["AAA"], amount_paid: 66.99, deposit_amount: 66.99 },
    booking({ baseTotalPrice: 130, totalPrice: 133.98, discounts: ["AAA"] }),
    [priceStay(stay, prices(90, 70))]);
  assert.equal(bill.bankDailyPrice, 65);
  assert.equal(bill.cardRemainingBalance, 66.99);
  assert.deepEqual(bill.requestedDiscounts, ["AAA"]);
});

test("bank payment uses the same booked base rate and later card payment uses its card rate", () => {
  const source = booking({ paymentMethod: "bank", totalPrice: 150 });
  const bankRow = { ...reservation, payment_method: "bank", amount_paid: 75, deposit_amount: 75 };
  const events = [{ amount: 75, note: "ACH deposit. Price type: bank" }];
  const bankBill = summarize(bankRow, source, undefined, events);
  const cardBill = summarize({ ...bankRow, payment_method: "card" }, source, undefined, events);
  assert.equal(bankBill.remainingBalance, 75);
  assert.equal(cardBill.remainingBalance, 77.99);
  assert.equal(bankBill.cardRemainingBalance, cardBill.cardRemainingBalance);
});

test("card-paid deposit can be followed by a bank-priced night without charging the fee twice", () => {
  const row = { ...reservation, payment_method: "bank", amount_paid: 152.99 };
  const bill = summarize(row, booking(), undefined, [
    { amount: 75, note: "Cash payment. Price type: bank" },
    { amount: 77.99, note: "Card deposit. Price type: card" }
  ]);
  assert.equal(bill.bankRemainingBalance, 0);
  assert.equal(bill.cardRemainingBalance, 0);
  assert.equal(bill.unpaidStayNights, 0);
});

test("partial card payments retain the booked nightly rate and payment credit", () => {
  const bill = summarize({ ...reservation, amount_paid: 20 });
  assert.equal(bill.paidChargeableNights, 0);
  assert.equal(bill.partialPaymentCredit, 20);
  assert.equal(bill.bankRemainingBalance, 130);
  assert.equal(bill.cardRemainingBalance, 135.98);
  assert.deepEqual(bill.cardPaymentOptions, [{ nights: 1, amount: 57.99 }, { nights: 2, amount: 135.98 }]);
});

test("fully paid QR/card checkout has no new balance at check-in", () => {
  const bill = summarize({ ...reservation, amount_paid: 155.98 });
  assert.equal(bill.remainingBalance, 0);
  assert.equal(bill.cardRemainingBalance, 0);
  assert.equal(bill.unpaidStayNights, 0);
});

test("booked pricing keeps seventh-night-free and two-night deposit rules", () => {
  for (const [nights, leaveDate] of [[7, "2026-10-16"], [8, "2026-10-17"], [14, "2026-10-23"], [28, "2026-11-06"]]) {
    const charged = calculateChargeableNights(nights);
    const source = { ...booking({ baseTotalPrice: charged * 75, totalPrice: Number((charged * 77.99).toFixed(2)) }), leave_date: leaveDate };
    const deposit = nights > 7 ? 155.98 : 77.99;
    const bill = summarize({ ...reservation, deposit_amount: deposit, amount_paid: deposit }, source,
      [priceStay({ ...stay, leave_date: leaveDate })]);
    assert.equal(bill.totalStayNights, nights);
    assert.equal(bill.totalChargeableNights, charged);
    assert.equal(bill.bankTotalPrice, charged * 75);
    assert.equal(bill.cardTotalPrice, Number((charged * 77.99).toFixed(2)));
    assert.equal(bill.requiredCardDepositAmount, deposit);
  }
  const source = { ...booking({ baseTotalPrice: 450, totalPrice: 467.94 }), leave_date: "2026-10-16" };
  const bill = summarize({ ...reservation, amount_paid: 467.94 }, source,
    [priceStay({ ...stay, leave_date: "2026-10-16" })]);
  assert.equal(bill.paidStayNights, 7);
  assert.equal(bill.cardRemainingBalance, 0);
});

test("new checkout saves a durable regular/discounted nightly card quote", () => {
  const regular = createBookingPricingQuote(priceStay(stay, prices(75, 65)), []);
  const discount = createBookingPricingQuote(priceStay(stay, prices(75, 65)), ["AAA"]);
  assert.deepEqual(regular, { version: 1, pricingCategory: "off_river_small_rig", discountQualified: false, bankDailyPrice: 75, cardDailyPrice: 77.99 });
  assert.equal(discount.bankDailyPrice, 65);
  assert.equal(discount.cardDailyPrice, 66.99);
  const bill = summarize(reservation, booking({ pricingQuote: regular }));
  assert.equal(bill.cardRemainingBalance, 77.99);
});

test("saved card quote is used even when it differs from current card rounding", () => {
  const source = booking({ pricingQuote: { version: 1, pricingCategory: "off_river_small_rig", discountQualified: false, bankDailyPrice: 75, cardDailyPrice: 78.49 } });
  const bill = summarize({ ...reservation, amount_paid: 78.49 }, source);
  assert.equal(bill.cardDailyPrice, 78.49);
  assert.equal(bill.cardRemainingBalance, 78.49);
});

test("ordinary contact, check-in, and payment info edits preserve the quote", () => {
  const bill = summarize({ ...reservation, first_name: "Updated", notes: "Checked in", amount_paid: 0, deposit_amount: 0 });
  assert.equal(bill.bankDailyPrice, 75);
  assert.equal(bill.requiredDepositAmount, 0);
  assert.equal(bill.cardRemainingBalance, 155.98);
});

test("intentional pricing and dates/site changes use the current admin configuration", () => {
  const live = [priceStay()];
  for (const row of [
    { ...reservation, requested_discounts: ["Admin confirmed discount"] },
    { ...reservation, pricing_category_override: "prime_river" },
    { ...reservation, billing_mode: "monthly" },
    { ...reservation, billing_mode: "manual_total" },
    { ...reservation, reservation_term: "yearly" }
  ]) assert.equal(applyBookedPricing(row, live, booking()), live);
  for (const segment of [
    { ...stay, site_id: 5 }, { ...stay, arrival_date: "2026-10-10" }, { ...stay, leave_date: "2026-10-12" }
  ]) {
    const changed = [priceStay(segment)];
    assert.equal(applyBookedPricing(reservation, changed, booking()), changed);
  }
  assert.equal(applyBookedPricing(reservation, [...live, ...live], booking()).length, 2);
});

test("same explicit pricing category and renamed discount qualification keep new quotes", () => {
  const source = booking({ discounts: ["AAA"], baseTotalPrice: 130, totalPrice: 133.98,
    pricingQuote: createBookingPricingQuote(priceStay(stay, prices(75, 65)), ["AAA"]) });
  const bill = summarize({ ...reservation, pricing_category_override: "off_river_small_rig", requested_discounts: ["Admin confirmed discount"], amount_paid: 66.99 }, source);
  assert.equal(bill.bankDailyPrice, 65);
  assert.equal(bill.cardRemainingBalance, 66.99);
});

test("missing current rate table does not erase a valid booked quote", () => {
  const bill = summarize(reservation, booking(), [priceStay(stay, new Map())]);
  assert.equal(bill.bankDailyPrice, 75);
  assert.equal(bill.cardRemainingBalance, 77.99);
  assert.equal(bill.siteStays[0].pricingConfigured, true);
});

test("missing or invalid quotes do not guess historical prices or mutate live pricing", () => {
  const live = [priceStay()];
  const before = structuredClone(live);
  for (const source of [null, booking({ baseTotalPrice: null }), booking({ baseTotalPrice: "oops" }), booking({ baseTotalPrice: -150 })]) {
    assert.equal(applyBookedPricing(reservation, live, source), live);
  }
  applyBookedPricing(reservation, live, booking());
  assert.deepEqual(live, before);
  const bill = summarize(reservation, null, live);
  assert.equal(bill.bankDailyPrice, 65);
});

test("schedule quotes are loaded in one parameterized batch without contact data", async () => {
  let calls = 0;
  const db = { query: async (sql, params) => {
    calls += 1;
    assert.match(sql, /reservation_id = ANY\(\$1::bigint\[\]\)/);
    assert.doesNotMatch(sql, /email|phone|firstName|lastName/);
    assert.deepEqual(params, [[42, 43]]);
    return { rows: [{ ...booking(), reservation_id: "42" }] };
  } };
  assert.equal((await loadBookedPricing(db, [])).size, 0);
  const result = await loadBookedPricing(db, [42, 43]);
  assert.equal(calls, 1);
  assert.equal(result.get(42).pricing_payload.baseTotalPrice, 150);
  assert.equal(result.has(43), false);
});

test("schedule and check-in reservation loaders both return the original quote", async () => {
  // Exercise the production loaders without starting Express, connecting to a
  // real database, or contacting Stripe/email services from the server bootstrap.
  const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");
  const declarations = ["nightsBetween", "isOpenEndedSegment", "fetchReservationDetails", "buildReservationDetailsFromParts", "fetchReservationList"].map((name) => {
    const start = source.indexOf(`async function ${name}(`) >= 0
      ? source.indexOf(`async function ${name}(`) : source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Missing production loader ${name}`);
    return source.slice(start, source.indexOf("\n}\n", start) + 3);
  });
  const liveRules = [{ site_category: "off_river_small_rig", number_of_days: 1, normal_price: 65, discount_price: 55 }];
  const row = { ...reservation, id: "42", status: "active" };
  const events = [{ reservation_id: "42", id: 1, amount: 77.99, note: "Stripe deposit. Price type: card" }];
  const checkIns = [{ reservation_id: "42", id: 2, discount_memberships: [], signed_name: "Guest" }];
  let quoteQueries = 0;
  const db = { query: async (sql) => {
    let rows;
    if (sql.includes("FROM reservations r")) rows = [row];
    else if (sql.includes("FROM stripe_payment_records")) rows = [{ id: 50, reservation_id: 42, amount_cents: 7500, payment_status: "processing" }];
    else if (sql.includes("FROM reservation_payment_events")) rows = events;
    else if (sql.includes("FROM reservation_check_ins")) rows = checkIns;
    else if (sql.includes("FROM reservation_site_stays rss")) rows = [{ ...stay, reservation_id: "42", id: 10 }];
    else if (sql.includes("FROM public_booking_checkouts")) { quoteQueries += 1; rows = [booking()]; }
    else assert.fail(`Unexpected loader query: ${sql}`);
    return { rowCount: rows.length, rows };
  } };
  const loaders = vm.runInNewContext(`${declarations.join("\n")}\n({ fetchReservationDetails, fetchReservationList })`, {
    applyBookedPricing, loadBookedPricing, loadBankPaymentStatuses, buildPricingRuleLookup, getPricingForSiteAndNights,
    sumReservationTotals, getComplimentaryNightDates, buildBillingSummary, applyBalanceWaiver, loadMonthlyBilling, withMonthlyBilling,
    toPriceNumber: (value) => value == null ? null : Number(value),
    serializeReservationCheckIn: (value) => value || null,
    loadPricingRules: async () => liveRules,
    openEndedStayDate: "9999-12-31"
  });
  const detail = await loaders.fetchReservationDetails(db, "42");
  const [schedule] = await loaders.fetchReservationList(db);
  for (const result of [detail, schedule]) {
    assert.equal(result.bankDailyPrice, 75);
    assert.equal(result.bankPayments[0].amount, 75);
    assert.equal(result.bankPayments[0].status, "pending");
    assert.equal(result.cardDailyPrice, getCardPrice(75));
    assert.equal(result.bankRemainingBalance, 75);
    assert.equal(result.cardRemainingBalance, 77.99);
    assert.equal(result.siteStays[0].bookingPriceLocked, true);
    assert.equal(result.checkIn.signed_name, "Guest");
    assert.equal(result.booking_payload, undefined);
    assert.equal(result.pricing_payload, undefined);
  }
  assert.equal(quoteQueries, 2); // One lookup per load, not per reservation.
});

const movedPaidNight = () => ({
  row: {...reservation, amount_paid:61.99, deposit_amount:70, requested_discounts:['Good Sam','Senior']},
  source: {...booking({baseTotalPrice:60,totalPrice:61.99,paymentMethod:'card',discounts:['Good Sam','Senior']}),
    arrival_date:'2026-10-14',leave_date:'2026-10-15',payment_status:'completed',amount_cents:'6199'},
  segment: {...stay,site_id:2,arrival_date:'2026-10-13',leave_date:'2026-10-14'},
});

test('Dennis’s completed $61.99 night remains fully paid after a date/site move to the $72.99 card rate', () => {
  const {row,source,segment}=movedPaidNight();
  const live=[priceStay(segment,prices(75,70))];
  const before=structuredClone(live);
  const bill=summarize(row,source,live);
  assert.equal(bill.amountPaid,61.99);assert.equal(bill.bankTotalPrice,60);assert.equal(bill.cardTotalPrice,61.99);
  assert.equal(bill.paidStayNights,1);assert.equal(bill.unpaidStayNights,0);
  assert.equal(bill.bankRemainingBalance,0);assert.equal(bill.cardRemainingBalance,0);assert.equal(bill.remainingBalance,0);
  assert.deepEqual(bill.cardPaymentOptions,[]);assert.deepEqual(live,before);
});

test('extending a moved paid booking preserves its bought night and prices added unpaid nights at the new rate', () => {
  const {row,source,segment}=movedPaidNight();
  const bill=summarize(row,source,[priceStay({...segment,leave_date:'2026-10-16'},prices(75,70))]);
  assert.equal(bill.paidStayNights,1);assert.equal(bill.unpaidStayNights,2);
  assert.equal(bill.bankRemainingBalance,140);assert.equal(bill.cardRemainingBalance,145.98);
  assert.deepEqual(bill.cardPaymentOptions,[{nights:1,amount:72.99},{nights:2,amount:145.98}]);
  const partlyPaid=summarize({...row,amount_paid:131.99,payment_method:'bank'},source,
    [priceStay({...segment,leave_date:'2026-10-16'},prices(75,70))],[
      {id:2,amount:70,note:'Office cash payment. Price type: bank',recorded_at:'2026-10-13T18:00:00Z'},
      {id:1,amount:61.99,note:'Stripe card deposit. Price type: card',recorded_at:'2026-10-02T18:00:00Z'},
    ]);
  assert.equal(partlyPaid.paidStayNights,2);assert.equal(partlyPaid.unpaidStayNights,1);
  assert.equal(partlyPaid.bankRemainingBalance,70);assert.equal(partlyPaid.cardRemainingBalance,72.99);
});

test('paid-night protection spans consecutive site moves and preserves the free seventh night', () => {
  const {row,source,segment}=movedPaidNight();
  const paidWeek={...source,arrival_date:'2026-10-01',leave_date:'2026-10-08',amount_cents:'37194',
    pricing_payload:{...source.pricing_payload,baseTotalPrice:360,totalPrice:371.94}};
  const bill=summarize({...row,amount_paid:371.94},paidWeek,[
    priceStay({...segment,leave_date:'2026-10-16'},prices(75,70)),
    priceStay({...segment,site_id:3,arrival_date:'2026-10-16',leave_date:'2026-10-21'},prices(65,60)),
  ]);
  assert.equal(bill.totalStayNights,8);assert.equal(bill.paidStayNights,7);assert.equal(bill.unpaidStayNights,1);
  assert.equal(bill.bankRemainingBalance,60);assert.equal(bill.cardRemainingBalance,61.99);
});

test('unpaid/partial checkouts and reduced payment amounts do not invent settled nights after a move', () => {
  const {row,source,segment}=movedPaidNight();const live=[priceStay(segment,prices(75,70))];
  for(const changed of [{...source,payment_status:'pending'},{...source,amount_cents:2000},
    {...source,amount_cents:null},{...source,amount_cents:'invalid'}])assert.equal(applyBookedPricing(row,live,changed),live);
  assert.equal(applyBookedPricing({...row,amount_paid:20},live,source),live);
  assert.equal(applyBookedPricing({...row,requested_discounts:[]},live,source),live);
  assert.equal(summarize({...row,amount_paid:20},source,live).paidStayNights,0);
});

const riverUpgrade = ({ nightlyPrice = 80, amountPaid = 135.98, online = true } = {}) => {
  const lookup = buildPricingRuleLookup([
    { site_category: 'normal_river', number_of_days: 1, normal_price: nightlyPrice, discount_price: nightlyPrice - 10 }
  ]);
  const row = { ...reservation, amount_paid: amountPaid };
  const source = online ? {
    ...booking({ baseTotalPrice: 130, totalPrice: 135.98 }),
    payment_status: 'completed', amount_cents: 13598
  } : null;
  const segment = priceStay({ ...stay, site_id: 9, river_category: 'normal_river' }, lookup);
  return summarize(row, source, [segment]);
};

test('a fully paid two-night booking moved to river pricing owes only the $30 card difference', () => {
  for (const online of [true, false]) {
    const bill = riverUpgrade({ online });
    assert.equal(bill.amountPaid, 135.98);
    assert.equal(bill.cardTotalPrice, 165.98);
    assert.equal(bill.cardRemainingBalance, 30);
    assert.equal(bill.remainingBalance, 30);
    assert.equal(bill.unpaidStayNights, 1);
    assert.deepEqual(bill.cardPaymentOptions, [{ nights: 1, amount: 30 }]);
    const settled = riverUpgrade({ online, amountPaid: 165.98 });
    assert.equal(settled.cardRemainingBalance, 0);
    assert.equal(settled.unpaidStayNights, 0);
  }
});

test('covering the new cash total does not erase a card-priced upgrade balance', () => {
  const bill = riverUpgrade({ nightlyPrice: 67 });
  assert.ok(bill.amountPaid > bill.bankTotalPrice);
  assert.equal(bill.cardRemainingBalance, 4);
  assert.deepEqual(bill.cardPaymentOptions, [{ nights: 1, amount: 4 }]);
});

test('cash payments still settle the cash-priced upgrade without leaving a card fee due', () => {
  const source = { ...booking({ baseTotalPrice: 130, totalPrice: 130, paymentMethod: 'bank' }),
    payment_status: 'completed', amount_cents: 13000 };
  const segments = riverUpgrade().siteStays;
  const row = { ...reservation, payment_method: 'bank', amount_paid: 130 };
  const events = [{ id: 1, amount: 130, note: 'Cash payment. Price type: bank' }];
  const bill = summarize(row, source, segments, events);
  assert.equal(bill.bankRemainingBalance, 30);
  const settled = summarize({ ...row, amount_paid: 160 }, source, segments, [
    ...events, { id: 2, amount: 30, note: 'Cash upgrade payment. Price type: bank' }
  ]);
  assert.equal(settled.bankRemainingBalance, 0);
  assert.equal(settled.cardRemainingBalance, 0);
  assert.equal(settled.unpaidStayNights, 0);
});

test('a split-site upgrade reprices only the moved night and keeps the original night quote', () => {
  const row = { ...reservation, amount_paid: 135.98 };
  const source = { ...booking({ baseTotalPrice: 130, totalPrice: 135.98 }),
    payment_status: 'completed', amount_cents: 13598 };
  const lookup = buildPricingRuleLookup([
    { site_category: 'normal_river', number_of_days: 1, normal_price: 80, discount_price: 70 }
  ]);
  const bill = summarize(row, source, [
    priceStay({ ...stay, leave_date: '2026-10-10' }, prices(90, 80)),
    priceStay({ ...stay, site_id: 9, river_category: 'normal_river', arrival_date: '2026-10-10' }, lookup)
  ]);
  assert.deepEqual(bill.totals.normalCardNightlyPrices, [67.99, 82.99]);
  assert.equal(bill.cardRemainingBalance, 15);
});

test('saved category quotes reprice river upgrades without relying on the original site category lookup', () => {
  const source = { ...booking({ baseTotalPrice: 130, totalPrice: 135.98,
    pricingQuote: createBookingPricingQuote(priceStay(stay, prices(65, 55)), []) }),
    booked_site_category: undefined, payment_status: 'completed', amount_cents: 13598 };
  const bill = riverUpgrade();
  const repriced = summarize({ ...reservation, amount_paid: 135.98 }, source, bill.siteStays);
  assert.equal(repriced.cardRemainingBalance, 30);
});

test('the terminal accepts the entered amount above the calculated balance and when the balance is zero', async () => {
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const start = source.indexOf('app.post("/api/reservations/:id/terminal-payments",');
  const end = source.indexOf('\napp.get("/api/stripe/terminal/payments/', start);
  assert.ok(start >= 0 && end > start);
  let handler;
  let bill = riverUpgrade();
  const intents = [], handoffs = [], records = [];
  const reader = { id: 'tmr_test', status: 'online' };
  const context = vm.createContext({
    app: { post: (_path, callback) => { handler = callback; } },
    ensureStripeConfigured: () => true,
    toAmountCents: amount => Math.round(Number(amount) * 100),
    stripeMotoEnabled: false,
    syncOpenStripePayments: async () => {},
    fetchReservationDetails: async () => ({ id: 42, status: 'active', ...bill }),
    resolveStripeTerminalReader: async () => reader,
    pool: { query: async (...args) => { records.push(args); } },
    stripe: {
      paymentIntents: { create: async params => { intents.push(params); return { id: 'pi_upgrade', currency: 'usd' }; } },
      terminal: { readers: { processPaymentIntent: async (...args) => { handoffs.push(args); return reader; } } }
    },
    presentSimulatedTerminalPayment: async value => value,
    serializeTerminalReader: value => value,
    openEndedStayDate: '9999-12-31'
  });
  vm.runInContext(source.slice(start, end), context);
  const send = async amount => {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ params: { id: '42' }, body: { amount } }, res);
    return res;
  };
  assert.equal((await send('0.00')).code, 400);
  assert.equal(intents.length, 0);
  const result = await send('45.00');
  assert.equal(result.code, 202);
  assert.equal(result.body.amount, '45.00');
  assert.equal(intents[0].amount, 4500);
  assert.equal(intents[0].metadata.payment_price_type, 'card');
  assert.equal(handoffs[0][1].payment_intent, 'pi_upgrade');
  assert.equal(records.length, 1);
  bill = riverUpgrade({ amountPaid: 165.98 });
  assert.equal((await send('30.00')).code, 202);
  assert.equal(intents.length, 2);
  assert.equal(intents[1].amount, 3000);
  assert.equal(handoffs.length, 2);
  assert.equal(records.length, 2);
  bill = { ...bill, status: 'canceled' };
  assert.equal((await send('30.00')).code, 400);
  assert.equal(intents.length, 2);
});

test('schedule attaches mixed bank/card payments when PostgreSQL returns integer reservation IDs and bigint event IDs', async () => {
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const declarations = ['nightsBetween', 'isOpenEndedSegment', 'fetchReservationDetails', 'buildReservationDetailsFromParts', 'fetchReservationList'].map(name => {
    const start = source.includes(`async function ${name}(`) ? source.indexOf(`async function ${name}(`) : source.indexOf(`function ${name}(`);
    return source.slice(start, source.indexOf('\n}\n', start) + 3);
  });
  for (const reservationId of [42, '42']) for (const childId of [42, '42']) {
    for (const scenario of [
      { paid: 152.99, method: 'bank', events: [[77.99, 'card'], [75, 'bank']], due: 0 },
      { paid: 152.99, method: 'card', events: [[75, 'bank'], [77.99, 'card']], due: 0 },
      { paid: 100, method: 'card', events: [[77.99, 'card'], [22.01, 'card']], due: 55.98 },
    ]) {
      const row = { ...reservation, id: reservationId, status: 'active', payment_method: scenario.method, amount_paid: scenario.paid };
      const events = scenario.events.map(([amount, type], index) => ({ id: String(index + 1), reservation_id: childId, amount: String(amount), note: `Payment. Price type: ${type}`, recorded_at: `2026-10-0${index + 1}T18:00:00Z` }));
      const db = { query: async sql => {
        let rows;
        if (sql.includes('FROM reservations r')) rows = [row];
        else if (sql.includes('FROM stripe_payment_records')) rows = [];
        else if (sql.includes('FROM reservation_payment_events')) rows = [...events].reverse();
        else if (sql.includes('FROM reservation_check_ins')) rows = [];
        else if (sql.includes('FROM reservation_site_stays rss')) rows = [{ ...stay, reservation_id: childId, id: 10 }];
        else if (sql.includes('FROM public_booking_checkouts')) rows = [booking()];
        else assert.fail(`Unexpected loader query: ${sql}`);
        return { rowCount: rows.length, rows };
      } };
      const loaders = vm.runInNewContext(`${declarations.join('\n')}\n({fetchReservationDetails,fetchReservationList})`, {
        applyBookedPricing, loadBookedPricing, loadBankPaymentStatuses, buildPricingRuleLookup, getPricingForSiteAndNights,
        sumReservationTotals, getComplimentaryNightDates, buildBillingSummary, applyBalanceWaiver, loadMonthlyBilling, withMonthlyBilling,
        toPriceNumber: value => value == null ? null : Number(value), serializeReservationCheckIn: value => value || null,
        loadPricingRules: async () => [{site_category:'off_river_small_rig',number_of_days:1,normal_price:65,discount_price:55}],
        openEndedStayDate:'9999-12-31',
      });
      const detail = await loaders.fetchReservationDetails(db, reservationId);
      const [schedule] = await loaders.fetchReservationList(db);
      assert.equal(detail.cardRemainingBalance, scenario.due);
      assert.equal(schedule.paymentEvents.length, 2, `Schedule discarded payments for reservation ${typeof reservationId} and child ${typeof childId}`);
      assert.equal(schedule.siteStays.length, 1);
      assert.equal(schedule.cardRemainingBalance, detail.cardRemainingBalance);
      assert.equal(schedule.bankRemainingBalance, detail.bankRemainingBalance);
      assert.equal(schedule.unpaidStayNights, detail.unpaidStayNights);
      if (scenario.due === 0) {
        assert.equal(schedule.remainingBalance, 0);
        assert.equal(schedule.unpaidStayNights, 0);
        assert.equal(schedule.cardPaymentOptions.length, 0);
      }
    }
  }
});
