import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultMonthlyRates, monthlyRateForDate, monthlySeason, monthlyElectricity, pacificDate } from './monthly-rates.js';
import { monthlyStatement } from './monthly-billing.js';
import { buildBillingSummary, sumReservationTotals } from './reservation-pricing.js';

const stays = [{ site_number: '1', river_category: 'normal_river', arrival_date: '2026-01-01', leave_date: '9999-12-31' }];
const reservation = { id: 1, billing_mode: 'monthly', monthly_rent_price: 1100, monthly_summer_rate: 1100 };

test('winter runs November 1 through April 30 and switches May 1 using Pacific dates', () => {
  for (const date of ['2026-11-01', '2026-12-31', '2027-01-01', '2027-04-30']) {
    assert.equal(monthlySeason(date), 'winter');
    assert.equal(monthlyRateForDate(reservation, stays, defaultMonthlyRates, date).rent, 700);
  }
  for (const date of ['2026-05-01', '2026-10-31', '2027-05-01']) {
    assert.equal(monthlyRateForDate(reservation, stays, defaultMonthlyRates, date).rent, 1100);
  }
  assert.equal(monthlySeason(pacificDate(new Date('2026-11-01T06:59:00Z'))), 'summer');
  assert.equal(monthlySeason(pacificDate(new Date('2026-11-01T07:00:00Z'))), 'winter');
});

test('guest winter overrides, zero rent, site moves, and cabin agreements are retained', () => {
  assert.equal(monthlyRateForDate({ ...reservation, monthly_winter_rate: 650 }, stays, defaultMonthlyRates, '2026-11-01').rent, 650);
  assert.equal(monthlyRateForDate({ ...reservation, monthly_winter_rate: 0 }, stays, defaultMonthlyRates, '2026-11-01').rent, 0);
  assert.equal(monthlyRateForDate({ monthly_rent_price: 500 }, stays, defaultMonthlyRates, '2026-11-01').rent, 500);
  assert.equal(monthlyRateForDate(reservation, [{ ...stays[0], river_category: 'off_river' }], defaultMonthlyRates, '2026-11-01').rent, 600);
  assert.equal(monthlyRateForDate({ monthly_rent_price: 1800 }, [{ ...stays[0], site_number: 'Cabin' }], defaultMonthlyRates, '2026-11-01').rent, 1800);
  const moves = [{ ...stays[0], leave_date: '2026-11-15' }, { ...stays[0], site_number: '2', river_category: 'off_river', arrival_date: '2026-11-15' }];
  assert.equal(monthlyRateForDate(reservation, moves, defaultMonthlyRates, '2026-11-20').rent, 600);
});

test('winter statements use saved differences with no allowance and exclude other/future months', () => {
  const statement = monthlyStatement({ reservation, stays, rates: defaultMonthlyRates, month: '2026-11', today: '2026-11-30',
    readings: [
      { reading: 3000, reading_date: '2026-12-01', usage_kwh: 1300 },
      { reading: 1700, reading_date: '2026-11-20', previous_reading: 1400, usage_kwh: 300 },
      { reading: 1400, reading_date: '2026-11-01', previous_reading: 1000, usage_kwh: 400 },
      { reading: 1000, reading_date: '2026-10-01', usage_kwh: 600 }
    ], charges: [{ description: 'Storage', amount: '25' }] });
  assert.equal(statement.rent, 700); assert.equal(statement.usage, 700);
  assert.equal(statement.electricCharge, 119); assert.equal(statement.total, 844);
  assert.equal(statement.electricAllowance, 0); assert.equal(statement.electricSeason, 'winter');
  assert.equal(statement.meterReadings.length, 2);
  const billing = buildBillingSummary({ ...reservation, monthly_rent_price: statement.rent,
    electric_meter_reading: 1700, monthly_billing: statement }, sumReservationTotals([]));
  assert.equal(billing.utilityPrice, 119); assert.equal(billing.bankTotalPrice, 844);
  assert.equal(billing.monthlyStatement.total, 844);
});

test('the first cumulative reading is a baseline and never a full-meter charge', () => {
  const statement = monthlyStatement({ reservation, stays, rates: defaultMonthlyRates, month: '2026-11', today: '2026-11-30',
    readings: [{ reading: 90000, reading_date: '2026-11-01', usage_kwh: null }] });
  assert.equal(statement.usage, null); assert.equal(statement.electricCharge, 0); assert.equal(statement.total, 700);
});

test('advance rent uses the next month season while electricity stays in its own service month', () => {
  for (const [month, rentMonth, rent] of [['2027-04', '2027-05', 1100], ['2026-10', '2026-11', 700], ['2026-12', '2027-01', 700]]) {
    const statement = monthlyStatement({ reservation, stays, rates: defaultMonthlyRates, month, rentMonth, today: `${month}-30`,
      readings: [{ reading: 1700, previous_reading: 1000, reading_date: `${month}-01`, usage_kwh: 700 }] });
    assert.equal(statement.rent, rent); assert.equal(statement.rentMonth, rentMonth); assert.equal(statement.electricMonth, month);
    const expectedElectric = month.endsWith('-10') ? 44 : 119;
    assert.equal(statement.electricCharge, expectedElectric); assert.equal(statement.total, rent + expectedElectric);
  }
});

test('electricity boundaries and the 1182 kWh winter bill apply the allowance only in summer', () => {
  for (const date of ['2026-11-01','2026-12-01','2027-01-01','2027-04-30']) {
    assert.equal(monthlyElectricity(1182,date).electricCharge,200.94);
    assert.equal(monthlyElectricity(100,date).electricCharge,17);
    assert.equal(monthlyElectricity(1182,date).electricAllowance,0);
  }
  for (const date of ['2026-05-01','2026-10-31','2027-05-01']) {
    assert.equal(monthlyElectricity(1182,date).electricCharge,125.94);
    assert.equal(monthlyElectricity(100,date).electricCharge,0);
    assert.equal(monthlyElectricity(1182,date).electricAllowance,75);
  }
  const statement=monthlyStatement({reservation,stays,rates:defaultMonthlyRates,month:'2026-05',today:'2026-05-31',
    readings:[{reading_date:'2026-05-01',usage_kwh:400},{reading_date:'2026-05-20',usage_kwh:300}]});
  assert.equal(statement.usage,700);assert.equal(statement.electricCharge,44);
});
