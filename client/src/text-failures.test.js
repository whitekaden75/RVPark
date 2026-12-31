import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { copyText, failedTextSummary, sendTextDraft } from './text-failures.js';

const send = request => sendTextDraft({ request, to: '5415550101', body: 'Hi' });

test('sent, rejected and unconfirmed texts are reported differently', async () => {
  assert.deepEqual(await send(async (path, options) => {
    assert.equal(path, '/messages'); assert.deepEqual(JSON.parse(options.body), { to: '5415550101', body: 'Hi' });
    return { status: 'queued', to: '+15415550101' };
  }), { sent: true, to: '+15415550101', warning: '' });
  const rejected = await send(async () => { throw Object.assign(new Error('Not a mobile phone.'), { status: 400, data: {} }); });
  assert.deepEqual(rejected, { sent: false, uncertain: false, message: 'Not a mobile phone.' });
  assert.equal((await send(async () => { throw Object.assign(new Error('Check first'), { status: 502, data: { uncertain: true } }); })).uncertain, true);
  assert.equal((await send(async () => { throw new TypeError('Failed to fetch'); })).uncertain, true);
  assert.equal((await send(async () => ({ status: 'failed' }))).sent, false);
  assert.match((await send(async () => ({ status: 'queued', storageWarning: 'Do not resend' }))).warning, /Do not resend/);
});

test('alerts name the guest and copying reports when the browser refuses', async () => {
  assert.equal(failedTextSummary([{ name: 'Jodi', state: 'failed' }]), 'Text to Jodi didn’t send');
  assert.equal(failedTextSummary([{ name: '', state: 'uncertain' }]), 'Text to a guest may not have sent');
  assert.equal(failedTextSummary([{}, {}]), '2 texts need attention');
  assert.equal(await copyText('Hi', { writeText: async () => {} }), 'Copied.');
  assert.match(await copyText('Hi', undefined), /Select the text/);
});

test('every text on the monthly page opens the window on that page, and alerts show on all admin pages', () => {
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  const open = app.slice(app.indexOf('function openMonthlyTextPreview('), app.indexOf('async function addMonthlyMeterReading'));
  assert.doesNotMatch(open, /setActivePage/);
  const page = app.slice(app.indexOf('<MonthlyWorkspace view='), app.indexOf('</MonthlyWorkspace>'));
  assert.equal(page.match(/onPreviewText=\{openMonthlyTextPreview\}/g).length, page.match(/onPreviewText=/g).length);
  assert.match(page, /<MonthlyTextDialog/);
  assert.match(app, /<\/main>\n\s*<FailedTextAlerts/);
});
