import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { buildFinanceReport } from './bookkeeping-finance.js';
import { buildTaxPackage, registerTaxPackageRoutes } from './bookkeeping-tax-package.js';
import { buildWorkbook } from './bookkeeping-xlsx.js';
import { crc32, ZipWriter } from './bookkeeping-zip.js';

const documents = [
  { id: 1, original_filename: 'oct.pdf', mime_type: 'application/pdf', storage_key: 'k1', file_size_bytes: '100', document_type: 'bank_statement', processing_status: 'approved', metadata: { statement: { accountName: 'Checking 1234', accountLast4: '1234', periodStart: '2026-10-01', periodEnd: '2026-10-31' } } },
  { id: 2, original_filename: 'depot.JPG', mime_type: 'image/jpeg', storage_key: 'k2', file_size_bytes: '50', document_type: 'receipt', processing_status: 'approved', metadata: {} },
  { id: 3, original_filename: 'late.png', mime_type: 'image/png', storage_key: 'k3', file_size_bytes: '50', document_type: 'receipt', processing_status: 'needs_review', metadata: {} },
  { id: 4, original_filename: 'property tax.pdf', mime_type: 'application/pdf', storage_key: 'k4', file_size_bytes: '10', document_type: 'tax_document', processing_status: 'approved', metadata: {}, uploaded_at: '2026-11-20T00:00:00Z' },
  { id: 5, original_filename: 'broken.pdf', mime_type: 'application/pdf', storage_key: 'k5', file_size_bytes: '10', document_type: 'other', processing_status: 'failed', metadata: {} },
];
const row = (id, documentId, overrides = {}) => { const doc = documents.find(item => item.id === documentId); return { id, document_id: documentId, document_type: doc?.document_type ?? null, source_document_type: doc?.document_type ?? null, source_filename: doc?.original_filename ?? null, status: 'approved', transaction_date: '2026-10-06', vendor: 'Store', total: '10.00', currency: 'USD', transaction_type: 'expense', category: 'Supplies', payment_account: documentId === 1 ? 'Checking 1234' : null, ...overrides }; };
const rows = [
  row(1, 1, { vendor: 'HOME DEPOT #4012', total: '48.00', category: 'Repairs & Maintenance' }), row(2, 2, { vendor: 'The Home Depot', total: '48.00', status: 'void' }),
  row(3, 1, { vendor: '=CMD()|SERVICE FEE', total: '12.00', category: null, receipt_exception: 'bank_fee' }), row(4, 1, { vendor: 'HOME DEPOT #4012', total: '8.00', transaction_type: 'refund', category: 'Repairs & Maintenance', transaction_date: '2026-10-20' }),
  row(5, 1, { vendor: 'Card payment', total: '300.00', transaction_type: 'transfer', category: null }), row(6, 1, { vendor: 'Firewood', total: '30.00', transaction_type: 'income', category: 'Revenue' }),
  row(7, 1, { vendor: 'Mystery', total: '77.00', status: 'pending' }), row(8, 3, { vendor: 'Grange', total: '19.00', status: 'pending' }), row(9, null, { vendor: 'Fruit stand', total: '5.00', receipt_exception: 'paid_cash' }),
  row(10, 1, { vendor: 'Plumber', total: '100.00', transaction_date: '2026-10-29' }),
];
const links = [{ id: 1, duplicate_transaction_id: 2, keeper_transaction_id: 1 }];
const stripe = (id, amount, fee, category, day) => ({ id, currency: 'usd', amount_cents: amount, fee_cents: fee, net_cents: amount - fee, reporting_category: category, activity_type: category, occurred_at: `2026-10-${day}T20:00:00Z`, description: `Guest ${id}`, balance_status: 'available' });
const report = { ...buildFinanceReport({ from: '2026-01-01', to: '2026-12-31', transactions: rows, stripeRows: [stripe('a', 50000, 1480, 'charge', '05'), stripe('b', -10000, 0, 'refund', '06'), stripe('c', -38520, 0, 'payout', '08'), stripe('d', -200, 0, 'fee', '09')],
  officeRows: [{ id: 1, amount: '250.00', recorded_at: '2026-10-11T20:00:00Z', payment_source: 'cash', guest_name: 'Pat Doe', reservation_id: 44 }] }), stripe: { configured: true } };
const build = () => buildTaxPackage({ report, rows, links, payouts: [], documents, today: '2026-12-30' });
const sheet = (result, name) => result.sheets.find(item => item.name === name);
const total = (item, index) => Math.round(item.rows.reduce((sum, value) => sum + (Number(value[index]) || 0), 0) * 100) / 100;

test('every sheet adds up to the on-screen profit and loss', () => {
  const result = build();
  assert.deepEqual(result.totals, { income: 680, expenses: 173.8, net: 506.2 });
  assert.equal(total(sheet(result, 'Income'), 3), report.summary.netRevenue);
  assert.equal(total(sheet(result, 'Expenses'), 4), report.summary.totalExpenses);
  const months = sheet(result, 'By month').rows.filter(item => item[0]?.type === 'bold').map(item => item.at(-1).value);
  assert.deepEqual(months, [report.summary.netRevenue, report.summary.totalExpenses]);
  assert.equal(total(sheet(result, 'Transfers'), 3), 685.2);
  assert.deepEqual(sheet(result, 'Vendors').rows[1].slice(0, 5), ['The Home Depot', 1, 40, 40, 0]);
});

test('receipts are filed by category and gaps are listed in plain words', () => {
  const result = build();
  assert.deepEqual(result.files.map(file => file.path), ['Receipts/Repairs & Maintenance/2026-10-06 The Home Depot $48.00.jpg', 'Statements/Checking 1234/2026-10-01 to 2026-10-31.pdf', 'Tax documents/property tax.pdf']);
  assert.equal(sheet(result, 'Expenses').rows.find(item => item[8] === 1)[6].link, 'Receipts/Repairs & Maintenance/2026-10-06 The Home Depot $48.00.jpg');
  assert.deepEqual(sheet(result, 'No receipt').rows.map(item => [item[1], item[4]]).sort(), [['=CMD()|SERVICE FEE', 'Bank or card fee'], ['Fruit stand', 'Paid in cash'], ['Plumber', 'Receipt still missing']]);
  assert.deepEqual(sheet(result, 'Open items').rows.map(item => item[1]).sort(), ['Grange', 'Mystery']);
  const keys = result.checks.map(item => item.key);
  for (const key of ['lines', 'receipts', 'waiting', 'uncategorized', 'missing', 'gap-Checking 1234', 'stripe', 'deposits']) assert.ok(keys.includes(key), key);
  assert.match(result.readme, /Net income:  \$506\.20/);
});

function readZip(buffer) {
  const files = new Map(), end = buffer.lastIndexOf(Buffer.from('504b0506', 'hex'));
  let at = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < buffer.readUInt16LE(end + 10); index++) {
    const method = buffer.readUInt16LE(at + 10), crc = buffer.readUInt32LE(at + 16), size = buffer.readUInt32LE(at + 20), length = buffer.readUInt16LE(at + 28), local = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + length).toString(), start = local + 30 + buffer.readUInt16LE(local + 26), raw = buffer.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    assert.equal(crc32(data), crc, name); files.set(name, data); at += 46 + length;
  }
  return files;
}

test('ZIP files are valid and vendor names cannot become spreadsheet formulas', async () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const files = readZip(await buildWorkbook(build().sheets));
  const expenses = files.get('xl/worksheets/sheet3.xml').toString();
  assert.match(expenses, /<is><t xml:space="preserve">=CMD\(\)\|SERVICE FEE<\/t>/);
  assert.doesNotMatch(expenses, /<f>[^<]*CMD/);
  assert.match(expenses, /HYPERLINK\("Receipts\/Repairs &amp; Maintenance/);
  assert.match(expenses, /<f>SUM\(E2:E\d+\)<\/f><v>173\.8<\/v>/);
  const zip = new ZipWriter(async () => {}); await zip.add('a', 'x'); await assert.rejects(zip.add('a', 'y'), /Duplicate/);
});

test('the download contains every file, and lists any that storage could not return', async () => {
  const handlers = new Map(), app = Object.fromEntries(['get', 'post', 'patch', 'delete'].map(method => [method, (path, ...list) => handlers.set(path, list.at(-1))]));
  const client = { release() {}, query: async sql => /information_schema/.test(sql) ? { rows: [{ found: 5 }] } : /storage_key/.test(sql) ? { rows: documents } : /bookkeeping_consolidations/.test(sql) ? { rows: links } : /bookkeeping_transactions/.test(sql) ? { rows } : { rows: [] } };
  const storage = { send: async ({ input }) => { if (input.Key === 'k4') throw new Error('gone'); return { Body: [Buffer.from(`file ${input.Key}`)] }; } };
  registerTaxPackageRoutes(app, { pool: { connect: async () => client }, report: async () => report, storage, bucket: 'test' });
  const chunks = [], headers = {};
  const res = { setHeader(name, value) { headers[name] = value; }, type() { return this; }, write(chunk, done) { chunks.push(chunk); done(); }, end() { this.ended = true; }, destroy() { this.destroyed = true; } };
  await handlers.get('/api/bookkeeping/tax-package')({ query: {} }, res);
  assert.equal(res.ended, true); assert.match(headers['Content-Disposition'], /Riverpark 2026 tax package\.zip/);
  const files = readZip(Buffer.concat(chunks)), root = 'Riverpark 2026 tax package';
  assert.equal(files.get(`${root}/Receipts/Repairs & Maintenance/2026-10-06 The Home Depot $48.00.jpg`).toString(), 'file k2');
  assert.match(files.get(`${root}/FILES THAT COULD NOT BE ADDED.txt`).toString(), /property tax\.pdf/);
  assert.ok(files.has(`${root}/Books.xlsx`) && files.has(`${root}/Read me first.txt`));
});

test('a reimbursed purchase is listed once, under the store, with its receipt', () => {
  const list = [row(20, 1, { vendor: 'ZELLE TO SAM', total: '60.00' }), row(21, 2, { vendor: 'The Home Depot', total: '60.00', status: 'void' })];
  const result = buildTaxPackage({ report: { ...buildFinanceReport({ from: '2026-01-01', to: '2026-12-31', transactions: list }), stripe: {} }, rows: list, payouts: [], documents, today: '2026-12-30',
    links: [{ id: 1, duplicate_transaction_id: 21, keeper_transaction_id: 20, previous_values: { kind: 'reimbursement' } }] });
  const [only, ...rest] = sheet(result, 'Expenses').rows.filter(item => item[8]);
  assert.equal(rest.length, 0);
  assert.deepEqual([only[2], only[3], only[4]], ['The Home Depot', 'Reimbursement (ZELLE TO SAM, The Home Depot)', 60]);
  assert.ok(only[6].link);
});
