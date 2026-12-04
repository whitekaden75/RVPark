import test from 'node:test';
import assert from 'node:assert/strict';
import { planMeterEdit } from './monthly-meter-edits.js';

const rows = [
  { id: '1', reading: 1000, reading_date: '2026-09-30', previous_reading: null, usage_kwh: null, electric_charge: null, note: '' },
  { id: '2', reading: 2000, reading_date: '2026-10-31', previous_reading: 1000, usage_kwh: 1000, electric_charge: 95, note: '' },
  { id: '3', reading: 3000, reading_date: '2026-11-30', previous_reading: 2000, usage_kwh: 1000, electric_charge: 170, note: '' },
  { id: '4', reading: 3100, reading_date: '2026-12-01', previous_reading: 3000, usage_kwh: 100, electric_charge: 17, note: '' }
];
const body = { reading: '2100', readingDate: '2026-10-31', note: 'Corrected typo' };
test('editing a historical reading recalculates its next interval and monthly seasonal totals', () => {
  const plan = planMeterEdit(rows, 2, body, '2026-12-03');
  assert.equal(plan.changes.length, 2);
  assert.equal(plan.readings[1].usage_kwh, 1100);
  assert.equal(plan.readings[2].previous_reading, 2100);
  assert.equal(plan.readings[2].usage_kwh, 900);
  assert.deepEqual(plan.readings[3], rows[3]);
  assert.deepEqual(plan.affectedMonths, [
    { month: '2026-10', before: { usage: 1000, electricCharge: 95 }, after: { usage: 1100, electricCharge: 112 } },
    { month: '2026-11', before: { usage: 1000, electricCharge: 170 }, after: { usage: 900, electricCharge: 153 } }
  ]);
  assert.equal(rows[1].reading, 2000);
});
test('baseline edits do not bill cumulative meters, and first imported intervals preserve their baseline', () => {
  const plan = planMeterEdit(rows, 1, { ...body, reading: 1100, readingDate: '2026-09-30' }, '2026-12-03');
  assert.equal(plan.readings[0].usage_kwh, null);
  assert.equal(plan.readings[1].usage_kwh, 900);
  const imported = planMeterEdit([rows[1]], 2, body, '2026-12-03');
  assert.equal(imported.readings[0].previous_reading, 1000);
  assert.equal(imported.readings[0].usage_kwh, 1100);
});
test('moving a date recomputes both affected months and only applies a summer allowance once', () => {
  const plan = planMeterEdit(rows, 2, { ...body, reading: 2000, readingDate: '2026-11-01' }, '2026-12-03');
  assert.equal(plan.affectedMonths[0].after.electricCharge, 0);
  assert.equal(plan.affectedMonths[1].after.usage, 2000);
  assert.equal(plan.affectedMonths[1].after.electricCharge, 340);
  const sameMonth = rows.map(row => ({ ...row, reading_date: '2026-10-31' }));
  const summer = planMeterEdit(sameMonth, 2, body, '2026-12-03');
  assert.equal(summer.affectedMonths[0].after.electricCharge, 282);
});
test('edits reject invalid, reordered, decreasing and stale or disconnected meter intervals', () => {
  for (const change of [{ reading: '' }, { reading: -1 }, { reading: true }, { reading: 'Infinity' },
    { readingDate: '2026-02-30' }, { readingDate: '2026-12-04' }, { readingDate: '2026-09-01' },
    { reading: 999 }, { reading: 3001 }, { note: 'x'.repeat(501) }]) {
    assert.throws(() => planMeterEdit(rows, 2, { ...body, ...change }, '2026-12-03'));
  }
  assert.throws(() => planMeterEdit(rows, 99, body, '2026-12-03'), /not found/);
  const disconnected = rows.map(row => row.id === '3' ? { ...row, previous_reading: 500 } : row);
  assert.throws(() => planMeterEdit(disconnected, 2, body, '2026-12-03'), /separate meter baseline/);
  const originalToken = planMeterEdit(rows, 2, body, '2026-12-03').token;
  assert.notEqual(planMeterEdit([...rows, { ...rows[3], id: '5', reading: 3200 }], 2, body, '2026-12-03').token, originalToken);
  assert.notEqual(planMeterEdit(rows, 2, { ...body, reading: 2200 }, '2026-12-03').token, originalToken);
});
