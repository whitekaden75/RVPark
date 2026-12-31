import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { monthlyPaymentPayload, monthlyPaymentStorageKey, nextBillingMonth, paymentTenderLabel, prepareMonthlyPaymentText, saveMonthlyOfficePayment,
  calculateElectricityCharge, getElectricityAllowance, describeElectricity, loadMonthlyStatement, roundToDollar } from "./monthly-payments.js";

const reservation = { id: 42, first_name: "Guest", phone_number: "5415550101" };
const payment = { id: 1, amount: 900, tenderType: "cash", paymentMonth: "2026-11", paymentDate: "2026-11-01" };
test('corrected November drafts use the repaired quote and a fresh payment link without sending', async () => {
  const calls = [];
  const draft = await prepareMonthlyPaymentText({ reservation: { ...reservation, first_name: 'Jodi' },
    paymentMonth: '2026-11', correction: true, request: async (path, options) => {
      calls.push(path);
      if (!options) return { rent: 600, season: 'winter', total: 712.37, usage: 661, electricCharge: 112.37 };
      assert.equal(JSON.parse(options.body).customAmount, '712.37');
      assert.equal(JSON.parse(options.body).paymentPurpose, 'monthly');
      return { paymentUrl: 'https://park.example/?pay=fresh', cashAmount: 712.37, bankAmount: 717.37, bankProcessingFee: 5 };
    } });
  assert.match(draft.body, /corrected rent statement for December 2026/);
  assert.match(draft.body, /Electricity for November 2026: \$112\.37/);
  assert.match(draft.body, /Cash\/check total: \$712\.37/);
  assert.match(draft.body, /Total if paying online by bank: \$717\.37/);
  assert.ok(calls.every(path => !/messages|sms/.test(path)));
});
test("cash and check receipts show the actual tender, including existing office records", () => {
  assert.equal(paymentTenderLabel(payment), "Cash");
  assert.equal(paymentTenderLabel({ ...payment, tenderType: "check", checkNumber: "0012" }), "Check #0012");
  assert.equal(paymentTenderLabel({ note: "Office cash payment. Tender: cash. Price type: bank" }), "Cash");
  assert.equal(paymentTenderLabel({ paymentSource: "stripe" }), "Online payment");
});

test("cash clears stale check numbers and check entries require one", () => {
  const form = { ...payment, amount: "900.00", checkNumber: "stale" };
  assert.equal(monthlyPaymentPayload(form, "2026-11-01").checkNumber, "");
  assert.throws(() => monthlyPaymentPayload({ ...form, tenderType: "check", checkNumber: "" }, "2026-11-01"), /check number/);
});

test("failed saves retain the identical request for retry and only one successful save clears it", async () => {
  const values = new Map(), requests = [];
  const storage = { setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const payload = { ...payment, requestId: "same-request" };
  await assert.rejects(() => saveMonthlyOfficePayment({ reservationId: 42, payload, storage, request: async () => { throw Error("Connection lost"); } }), /Connection lost/);
  assert.deepEqual(JSON.parse(values.get(monthlyPaymentStorageKey(42))), payload);
  const result = await saveMonthlyOfficePayment({ reservationId: 42, payload, storage,
    request: async (path, options) => { requests.push([path, JSON.parse(options.body)]); return { payment, duplicate: true }; } });
  assert.equal(result.duplicate, true); assert.equal(values.size, 0);
  assert.deepEqual(requests, [["/reservations/42/monthly-office-payments", payload]]);
});

test("monthly statement buttons prepare a draft and link without ever calling the SMS endpoint", async () => {
  const calls = [];
  const statement = { rent: 700, season: 'winter', total: 845, usage: 700, electricCharge: 119, electricAllowance: 0,
    recurringCharges: [{ description: 'Storage', amount: 26 }],
    meterReadings: [{ previous_reading: 1000, reading: 1700, reading_date: '2026-11-01', usage_kwh: 700 }] };
  const draft = await prepareMonthlyPaymentText({ reservation, amount: "900", paymentMonth: "2026-11", baseUrl: "https://park.example",
    request: async (path, options) => { calls.push([path, options && JSON.parse(options.body)]);
      return options ? { paymentUrl: "https://park.example/?pay=token", cashAmount: '845.00', bankAmount: '850.00', bankProcessingFee: '5.00' } : structuredClone(statement); } });
  assert.equal(calls.length, 2); assert.equal(calls[0][0], '/reservations/42/monthly-statement?month=2026-11&rentMonth=2026-12');
  assert.equal(calls[1][0], "/reservations/42/payment-links");
  assert.equal(calls[1][1].paymentPurpose, "monthly");
  assert.equal(calls[1][1].customAmount, "845.00");
  assert.equal(draft.to, "5415550101"); assert.match(draft.body, /November 2026/); assert.match(draft.body, /\$845\.00/);
  assert.match(draft.body, /Hi Guest, your rent for December 2026 is ready/);
  assert.match(draft.body, /Rent for December 2026 \(winter rate\): \$700\.00/);
  assert.match(draft.body, /Electricity for November 2026: \$119\.00/);
  assert.doesNotMatch(draft.body,/Meter |kWh|allowance/i);
  assert.equal(calls[1][1].description, 'Rent for December 2026 and electricity for November 2026');
  assert.match(draft.body, /Storage: \$26\.00/);
  assert.match(draft.body, /Cash and check are accepted in our office with no processing fee/);
  assert.match(draft.body, /Online bank processing fee: \$5\.00/);
  assert.match(draft.body, /Cash\/check total: \$845\.00/);
  assert.match(draft.body, /Total if paying online by bank: \$850\.00/);
  assert.match(draft.body, /Pay securely by bank account: https:\/\/park.example/);
  assert.doesNotMatch(draft.body, /card|credit|debit/i);
  const reloaded = await prepareMonthlyPaymentText({ reservation, paymentMonth: '2026-11',
    request: async (_path, options) => options ? { paymentUrl: 'https://park.example/pay' } : JSON.parse(JSON.stringify(statement)) });
  assert.match(reloaded.body, /Electricity for November 2026: \$119\.00/);
  assert.doesNotMatch(reloaded.body,/Meter |kWh|allowance/i);
});

test('advance rent rolls over December and uses the server quote for the coming season', async () => {
  assert.equal(nextBillingMonth('2026-12'), '2027-01');
  for (const bad of ['', '2026-13', '2026-00']) assert.throws(() => nextBillingMonth(bad), /electricity month/);
  const calls = [];
  const draft = await prepareMonthlyPaymentText({ reservation, amount: '744', paymentMonth: '2027-04',
    request: async (path, options) => {
      calls.push(path);
      if (!options) return { rent: 1100, season: 'summer', total: 1219, usage: 700, electricCharge: 119, electricAllowance: 0 };
      assert.equal(JSON.parse(options.body).customAmount, '1219.00');
      return { paymentUrl: 'https://park.example/pay' };
    } });
  assert.equal(calls[0], '/reservations/42/monthly-statement?month=2027-04&rentMonth=2027-05');
  assert.match(draft.body, /Rent for May 2027 \(summer rate\): \$1,100\.00/);
  assert.match(draft.body, /Electricity for April 2027: \$119\.00/);
  assert.doesNotMatch(draft.body,/allowance/i);
});

test('staff can explicitly request a partial amount without losing the saved statement breakdown', async () => {
  const draft = await prepareMonthlyPaymentText({ reservation, amount: '100', useCustomAmount: true, paymentMonth: '2026-11',
    request: async (_path, options) => {
      if (!options) return { rent: 700, season: 'winter', total: 819, usage: 700, electricCharge: 119 };
      assert.equal(JSON.parse(options.body).customAmount, '100.00');
      return { paymentUrl: 'https://park.example/pay' };
    } });
  assert.match(draft.body, /Statement total: \$819\.00/);
  assert.match(draft.body, /Requested payment: \$100\.00/);
});

test("cash and check receipt buttons only return reviewable drafts", async () => {
  for (const tenderType of ["cash", "check"]) {
    const draft = await prepareMonthlyPaymentText({ reservation, payment: { ...payment, tenderType, checkNumber: "0012" },
      request: () => assert.fail("receipts must not call a payment or SMS API") });
    assert.match(draft.body, new RegExp(tenderType)); assert.match(draft.body, /\$900\.00/);
    assert.match(draft.body, /2026-11-01/);
  }
});

test('bank receipts show the amount actually paid and itemize the fee without inflating rent', async () => {
  const draft = await prepareMonthlyPaymentText({ reservation, payment: { ...payment, amount: 725.94,
    totalAmount: 730.94, processingFee: 5, tenderType: null, paymentSource: 'stripe' },
    request: () => assert.fail('receipt preparation must not charge or send') });
  assert.match(draft.body, /we received \$730\.94/);
  assert.match(draft.body, /Rent\/utilities payment: \$725\.94/);
  assert.match(draft.body, /Bank processing fee: \$5\.00/);
});

test("saving meter readings keeps staff on the monthly card and preview opens the message window on the same page only on demand", async () => {
  const source = readFileSync(new URL("./App.jsx", import.meta.url), "utf8");
  const state = { draft: null, page: "monthly", amounts: {} };
  const context = vm.createContext({
    monthlyEditValues: { 42: { meter: "900" } }, monthlyMeterHistory: { 42: [{ reading: 100 }] }, today: '2026-11-30',
    window: { confirm: text => { state.confirmation = text; return true; } }, formatCurrency: value => `$${value}`, formatPhoneNumber: value => value,
    calculateElectricityCharge,
    apiRequest: async (_path, options) => options ? { id: 2, reading: 900, usage: 750, usage_kwh: 750 }
      : [{ id: 1, reading: 150, reading_date: '2026-11-01', usage_kwh: 50 }],
    setMonthlyMeterHistory() {}, setMonthlyChargeAmounts: fn => { state.amounts = fn(state.amounts); }, setAdminSaveNotice() {},
    ensureReservationsLoaded: async () => {}, setMonthlyTextResult() {}, setMonthlyTextDraft: value => { state.draft = value; },
    setActivePage: value => { state.page = value; },
    setAddingMonthlyMeter() {}, setMonthlyEditValues() {}
  });
  const start = source.indexOf("  function openMonthlyTextPreview(");
  const end = source.indexOf("\n  async function toggleMonthlyMeterHistory", start);
  vm.runInContext(`${source.slice(start, end)}\nthis.saveReading = addMonthlyMeterReading; this.preview = openMonthlyTextPreview;`, context);
  await context.saveReading(reservation);
  assert.equal(state.draft, null); assert.equal(state.page, "monthly"); assert.equal(state.amounts[42], undefined);
  assert.match(state.confirmation, /Previous reading: 150/);
  assert.match(state.confirmation, /Usage since previous reading: 750 kWh/);
  assert.match(state.confirmation, /Total usage for 2026-11: 800 kWh/);
  assert.match(state.confirmation, /Electric charge for month: \$136/);
  context.preview({ to: "5415550101", body: "Review me before sending" });
  assert.equal(state.page, "monthly"); assert.equal(state.draft.body, "Review me before sending");
});

test('Jodi winter text matches the requested concise format and retains the correct totals',async()=>{
  const draft=await prepareMonthlyPaymentText({reservation:{...reservation,first_name:'Jodi'},paymentMonth:'2026-11',
    request:async(_path,options)=> options ? {paymentUrl:'https://park.example/pay',cashAmount:800.94,bankAmount:805.94,bankProcessingFee:5}
      : {rent:600,season:'winter',usage:1182,electricCharge:200.94,electricAllowance:0,total:800.94,
        meterReadings:[{previous_reading:55067,reading:56249,reading_date:'2026-11-30',usage_kwh:1182}]}});
  assert.equal(draft.body,[
    'Riverpark RV Resort',
    'Hi Jodi, your rent for December 2026 is ready:',
    'Rent for December 2026 (winter rate): $600.00',
    'Electricity for November 2026: $200.94',
    'Cash/check total: $800.94.',
    'Cash and check are accepted in our office with no processing fee.',
    'Online bank processing fee: $5.00.',
    'Total if paying online by bank: $805.94.',
    'Pay securely by bank account: https://park.example/pay'
  ].join('\n'));
});

test('summer text omits calculation details while electricity previews retain seasonal allowance rules',async()=>{
  for(const month of ['2026-11','2027-01','2027-04']) {
    assert.equal(getElectricityAllowance(month),0);assert.equal(calculateElectricityCharge(1182,month),200.94);
  }
  for(const month of ['2026-05','2026-10','2027-05']) {
    assert.equal(getElectricityAllowance(month),75);assert.equal(calculateElectricityCharge(1182,month),125.94);
    assert.equal(calculateElectricityCharge(100,month),0);
  }
  const draft=await prepareMonthlyPaymentText({reservation,paymentMonth:'2026-10',request:async(_path,options)=>
    options ? {paymentUrl:'https://park.example/pay'} : {rent:600,season:'winter',usage:1182,electricCharge:125.94,electricAllowance:75,total:725.94}});
  assert.match(draft.body,/Electricity for October 2026: \$125\.94/);
  assert.doesNotMatch(draft.body,/Meter |kWh|allowance/i);
});

test('cash/check totals round to the nearest dollar and the bank amounts stay exact', async () => {
  assert.deepEqual([800.94, '712.37', 0.2, 600].map(roundToDollar), ['801.00', '712.00', '1.00', '600.00']);
  assert.equal(roundToDollar(''), '');
  const calls = [];
  const draft = await prepareMonthlyPaymentText({ reservation, paymentMonth: '2026-11', request: async (path, options) => {
    if (!options) return { rent: 600, season: 'winter', usage: 1182, electricCharge: 200.94, total: 800.94 };
    calls.push(JSON.parse(options.body));
    return { paymentUrl: 'https://park.example/pay', cashAmount: '800.94', officeAmount: '801.00', bankAmount: '805.94', bankProcessingFee: '5.00' };
  } });
  assert.equal(calls[0].customAmount, '800.94');
  assert.match(draft.body, /Cash\/check total: \$801\.00 \(rounded to the nearest dollar\)\./);
  assert.match(draft.body, /Total if paying online by bank: \$805\.94/);
});

test('the usage shown to staff comes from the same lookup as the text and only reads', async () => {
  const statement = { rent: 600, season: 'winter', total: 800.94, usage: 1182, electricCharge: 200.94, electricAllowance: 0,
    meterReadings: [{ previous_reading: 55067, reading: 56249, reading_date: '2026-11-30', usage_kwh: 1182 }] };
  const shown = [], texted = [];
  const usage = describeElectricity(await loadMonthlyStatement({ reservationId: 42, paymentMonth: '2026-11',
    request: async (path, options) => { shown.push([path, options]); return statement; } }), '2026-11');
  const draft = await prepareMonthlyPaymentText({ reservation, paymentMonth: '2026-11',
    request: async (path, options) => { texted.push([path, options]); return options ? { paymentUrl: 'https://park.example/pay' } : statement; } });
  assert.equal(shown.length, 1); assert.deepEqual(shown[0], texted[0]); assert.equal(shown[0][1], undefined);
  assert.equal(usage.value, '1,182 kWh · $200.94'); assert.match(draft.body, /Electricity for November 2026: \$200\.94/);
  assert.match(usage.details[0], /55,067 → 56,249/);
});

test('missing readings and a starting reading are explained instead of shown as zero use', () => {
  assert.equal(describeElectricity({ usage: null, meterReadings: [] }, '2026-08').value, 'No usage recorded');
  assert.match(describeElectricity({ usage: null, meterReadings: [] }, '2026-08').details[0], /No meter reading/);
  assert.match(describeElectricity({ usage: null, meterReadings: [{ reading: 500, reading_date: '2026-11-30' }] }, '2026-11').details[0], /Only a starting meter reading/);
  assert.equal(describeElectricity({ usage: 0, electricCharge: 0, meterReadings: [] }, '2026-11').value, '0 kWh · $0.00');
});
