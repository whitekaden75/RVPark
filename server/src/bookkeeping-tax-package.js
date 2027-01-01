import path from 'node:path';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { bookkeepingRoutes } from './bookkeeping-http.js';
import { bookkeepingStorageConfig } from './bookkeeping-storage.js';
import { buildMatchBoard, isReceiptRow, isStatementRow, merchantWords, resolveEvidence, statementCoverage } from './bookkeeping-matching.js';
import { loadMatchData, matchingReady, MATCHING_MIGRATION, receiptExceptions } from './bookkeeping-match-actions.js';
import { buildWorkbook } from './bookkeeping-xlsx.js';
import { ZipWriter } from './bookkeeping-zip.js';

const cents = value => Math.round(Number(value || 0) * 100);
const dollars = value => Math.round(value) / 100;
const usd = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
const longDate = value => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`));
const monthName = value => new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}-15T12:00:00Z`));
const typeName = value => String(value || '').replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
const safeName = (value, fallback = 'Unknown') => String(value || '').normalize('NFKD').replace(/['’`\u0300-\u036f]/g, '').replace(/[^\w .&()$-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 60).trim() || fallback;
const extension = doc => (path.extname(doc.original_filename || '').match(/^\.[a-z0-9]{1,5}$/i)?.[0] || ({ 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'text/csv': '.csv' })[doc.mime_type] || '').toLowerCase();

function monthsBetween(from, to) {
  const months = [];
  for (let at = new Date(`${from.slice(0, 7)}-01T00:00:00Z`); at.toISOString().slice(0, 7) <= to.slice(0, 7); at.setUTCMonth(at.getUTCMonth() + 1)) months.push(at.toISOString().slice(0, 7));
  return months;
}

// Every sheet comes from the same entries as the on-screen report, so the totals always agree.
export function buildTaxPackage({ report, rows, links, payouts, documents, today }) {
  const { from, to } = report, inPeriod = date => Boolean(date) && date >= from && date <= to;
  const board = buildMatchBoard({ rows, links, payouts }), { evidence, byId } = resolveEvidence(rows, links);
  const documentById = new Map(documents.map(doc => [String(doc.id), doc]));
  const files = new Map(), names = new Set();
  function addFile(documentId, folder, label) {
    const key = String(documentId), doc = documentById.get(key);
    if (!doc) return null;
    if (files.has(key)) return files.get(key);
    let name = `${folder}/${label}${extension(doc)}`;
    for (let copy = 2; names.has(name.toLowerCase()); copy++) name = `${folder}/${label} (${copy})${extension(doc)}`;
    names.add(name.toLowerCase());
    const file = { path: name, name: path.basename(name), documentId: key, storageKey: doc.storage_key, size: Number(doc.file_size_bytes || 0) };
    files.set(key, file);
    return file;
  }

  // Purchases made with someone's own money, by the entry that counts in the books.
  const paidBack = new Map();
  for (const link of links) {
    if (link.previous_values?.kind !== 'reimbursement') continue;
    const key = String(link.keeper_transaction_id); paidBack.set(key, [...(paidBack.get(key) || []), byId.get(String(link.duplicate_transaction_id))].filter(Boolean));
  }

  const income = [], expenses = [], transfers = [], noReceipt = [], vendors = new Map(), categoryMonths = new Map(), months = monthsBetween(from, to);
  const byMonth = (kind, category, date, amount) => {
    const key = `${kind}|${category}`;
    if (!categoryMonths.has(key)) categoryMonths.set(key, { kind, category, amounts: new Map() });
    const { amounts } = categoryMonths.get(key); amounts.set(date.slice(0, 7), (amounts.get(date.slice(0, 7)) || 0) + cents(amount));
  };
  const stripeFees = new Map();
  let uncategorized = 0, depositIncome = 0;
  for (const entry of [...report.entries].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    if (entry.fees) stripeFees.set(entry.date.slice(0, 7), (stripeFees.get(entry.date.slice(0, 7)) || 0) + cents(entry.fees));
    if (entry.source !== 'document') {
      const source = entry.source === 'stripe' ? 'Stripe' : 'Paid at the office';
      if (['income', 'refund', 'dispute'].includes(entry.type)) {
        income.push([entry.date, entry.vendor, entry.type === 'income' ? entry.category : typeName(entry.type), entry.amount, source, entry.reservationId ? Number(entry.reservationId) : null, entry.description, null]);
        byMonth('income', entry.type === 'income' ? entry.category : entry.type === 'refund' ? 'Guest refunds' : 'Card disputes', entry.date, entry.amount);
      } else if (entry.type === 'fee') { stripeFees.set(entry.date.slice(0, 7), (stripeFees.get(entry.date.slice(0, 7)) || 0) - cents(entry.amount)); }
      else transfers.push([entry.date, entry.vendor, entry.type === 'payout' ? 'Stripe deposit to bank' : typeName(entry.type), Math.abs(entry.amount), entry.amount < 0 ? 'Out of Stripe' : 'Into Stripe', source, null]);
      continue;
    }
    const paperwork = evidence.get(String(entry.transactionId)) || [], row = byId.get(String(entry.transactionId)) || {};
    const statementRow = paperwork.find(isStatementRow), receipts = paperwork.filter(item => isReceiptRow(item) && item.document_id != null);
    const category = entry.category || 'Uncategorized', reimbursed = paidBack.get(String(entry.transactionId)), vendor = receipts[0]?.vendor || reimbursed?.find(isReceiptRow)?.vendor || entry.vendor;
    const note = reimbursed ? [`Reimbursement (${[...new Set([entry.vendor, ...reimbursed.map(item => item.vendor)])].filter(Boolean).join(', ')})`, entry.description].filter(Boolean).join('. ') : entry.description;
    const account = statementRow?.payment_account || row.payment_account || (row.receipt_exception === 'paid_cash' ? 'Cash' : '');
    const attached = [...new Set(receipts.map(item => String(item.document_id)))].map((id, index, all) => addFile(id, `Receipts/${safeName(category)}`, `${entry.date} ${safeName(vendor)} $${entry.amount.toFixed(2)}${all.length > 1 ? ` part ${index + 1}` : ''}`)).filter(Boolean);
    const receiptCell = attached.length ? { link: attached[0].path, text: attached.length > 1 ? `Open (1 of ${attached.length})` : 'Open' } : null;
    if (entry.type === 'income') {
      income.push([entry.date, vendor, category, entry.amount, statementRow ? 'Bank deposit' : 'Entered by hand', null, entry.description, receiptCell]);
      byMonth('income', category, entry.date, entry.amount);
      if (statementRow) depositIncome += cents(entry.amount);
    } else if (['expense', 'refund'].includes(entry.type)) {
      const amount = entry.type === 'refund' ? -entry.amount : entry.amount;
      const missing = attached.length ? '' : receiptExceptions[row.receipt_exception] || (entry.type === 'refund' ? 'Store refund' : 'Missing');
      expenses.push([category, entry.date, vendor, note, amount, account, receiptCell || missing, statementRow?.source_filename || '', Number(entry.transactionId)]);
      byMonth('expense', category, entry.date, amount);
      if (!attached.length && entry.type === 'expense') noReceipt.push([entry.date, vendor, category, entry.amount, missing === 'Missing' ? 'Receipt still missing' : missing, account]);
      const key = merchantWords(vendor).slice(0, 3).join(' ') || vendor.toLowerCase();
      const item = vendors.get(key) || { name: vendor, count: 0, total: 0, bank: 0, card: 0, other: 0, categories: new Set() };
      if (entry.type === 'expense') item.count++;
      item.total += cents(amount); item[statementRow?.document_type === 'bank_statement' ? 'bank' : statementRow ? 'card' : 'other'] += cents(amount);
      item.categories.add(category); vendors.set(key, item);
    } else transfers.push([entry.date, vendor, typeName(entry.type), entry.amount, account, statementRow ? 'Statement' : 'Entered by hand', statementRow?.source_filename || '']);
    if (['income', 'expense', 'refund'].includes(entry.type) && category === 'Uncategorized') uncategorized++;
  }
  for (const [month, amount] of [...stripeFees].sort()) {
    if (!amount) continue;
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10), date = last < to ? last : to;
    expenses.push(['Payment processing fees', date, 'Stripe', `Card processing fees for ${monthName(month)}`, dollars(amount), 'Taken out of Stripe payments', 'Stripe records', '', null]);
    byMonth('expense', 'Payment processing fees', date, dollars(amount));
  }
  expenses.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

  // Statements and tax forms are included whole.
  const rowsByDocument = new Map();
  for (const row of rows) if (row.document_id != null) { const key = String(row.document_id); if (!rowsByDocument.has(key)) rowsByDocument.set(key, []); rowsByDocument.get(key).push(row); }
  const coverage = statementCoverage({ documents, rows, today });
  const statements = coverage.statements.filter(item => item.start && item.end && item.start <= to && item.end >= from).sort((a, b) => a.accountKey.localeCompare(b.accountKey) || a.start.localeCompare(b.start));
  const statementRows = statements.map(item => {
    const file = addFile(item.id, `Statements/${safeName(item.account)}`, `${item.start} to ${item.end}`);
    return [item.account, item.type === 'credit_card_statement' ? 'Credit card' : 'Bank', item.start, item.end, item.lineCount, item.balanced == null ? 'Not checked' : item.balanced ? 'Yes' : `Off by ${usd(Math.abs(item.difference))}`, file ? { link: file.path, text: 'Open' } : ''];
  });
  const laterLimit = new Date(Date.parse(to) + 120 * 86400000).toISOString().slice(0, 10);
  for (const doc of documents.filter(item => item.document_type === 'tax_document')) {
    const dates = (rowsByDocument.get(String(doc.id)) || []).map(row => row.transaction_date).filter(Boolean), uploaded = new Date(doc.uploaded_at || 0).toISOString().slice(0, 10);
    if (dates.length ? dates.some(inPeriod) : uploaded >= from && uploaded <= laterLimit) addFile(doc.id, 'Tax documents', safeName(path.basename(doc.original_filename || '', path.extname(doc.original_filename || '')), `Document ${doc.id}`));
  }

  // What is still unfinished for this period.
  const lineLabel = { sure: 'Ready to confirm', check: 'Needs a look', missing: 'Not recorded yet', duplicate: 'Possible duplicate' };
  // An approved expense that only lacks a receipt is already in the totals, so it is not "open".
  const onlyNeedsReceipt = line => line.status === 'approved' && (line.state === 'missing' || line.suggestion?.kind === 'receipt');
  const unfinished = board.lines.filter(line => (line.date ? inPeriod(line.date) : true) && line.state !== 'done' && !onlyNeedsReceipt(line));
  const looseReceipts = board.receipts.filter(row => row.status === 'pending' && !row.suggested && (row.date ? inPeriod(row.date) : true));
  const openItems = [...unfinished.map(line => [line.date, line.vendor || 'Unknown', typeName(line.type), line.amount, lineLabel[line.state], line.filename]), ...looseReceipts.map(row => [row.date, row.vendor || 'Unknown', typeName(row.type), row.amount, row.state === 'duplicate' ? 'Possible duplicate receipt' : 'Receipt not recorded yet', row.filename])].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const missingReceipts = noReceipt.filter(row => row[4] === 'Receipt still missing');
  const waiting = documents.filter(doc => ['uploaded', 'queued', 'processing', 'failed'].includes(doc.processing_status));
  const years = [...new Set(months.map(month => month.slice(0, 4)))];
  const gaps = years.flatMap(year => coverage.accountsFor(year)).map(account => ({ name: account.name, months: account.months.filter(item => months.includes(item.month) && ['none', 'part'].includes(item.status)).map(item => item.month) })).filter(account => account.months.length);
  const offBalance = statements.filter(item => item.balanced === false);
  const stripeMonths = new Set(report.entries.filter(entry => entry.source === 'stripe').map(entry => entry.date.slice(0, 7)));
  const quietStripe = report.stripe?.configured ? months.filter(month => !stripeMonths.has(month)) : [];
  const monthList = list => list.length > 3 ? `${list.length} months` : list.map(monthName).join(', ');
  const check = (key, count, title, detail, action, level = 'todo') => count ? { key, count, title, detail, action, level } : null;
  const checks = [
    check('lines', unfinished.length, `${unfinished.length} statement line${unfinished.length === 1 ? '' : 's'} not finished`, `${usd(dollars(unfinished.reduce((sum, line) => sum + cents(line.amount), 0)))} still to confirm.`, 'match'),
    check('receipts', looseReceipts.length, `${looseReceipts.length} receipt${looseReceipts.length === 1 ? '' : 's'} not recorded`, 'They have no statement line yet and are not in your totals.', 'match'),
    check('waiting', waiting.length, `${waiting.length} file${waiting.length === 1 ? '' : 's'} not read yet`, 'Files that failed can be tried again.', 'documents'),
    check('uncategorized', uncategorized, `${uncategorized} entr${uncategorized === 1 ? 'y has' : 'ies have'} no category`, 'Pick a category so they land in the right place.', 'transactions'),
    check('missing', missingReceipts.length, `${missingReceipts.length} expense${missingReceipts.length === 1 ? '' : 's'} missing a receipt`, `${usd(dollars(missingReceipts.reduce((sum, row) => sum + cents(row[3]), 0)))} total. They are counted, and listed for your tax preparer.`, 'match'),
    ...gaps.map(account => check(`gap-${account.name}`, account.months.length, `${account.name}: missing statements`, monthList(account.months), 'documents')),
    check('balance', offBalance.length, `${offBalance.length} statement${offBalance.length === 1 ? ' does' : 's do'} not add up`, offBalance.map(item => `${item.filename} is off by ${usd(Math.abs(item.difference))}`).slice(0, 3).join('. '), 'documents'),
    check('no-statements', statements.length ? 0 : 1, 'No bank or card statements for this period', 'Upload them so every payment is accounted for.', 'documents'),
    check('stripe', quietStripe.length, `No Stripe payments for ${monthList(quietStripe)}`, 'If you took card payments then, bring in your Stripe history.', 'stripe', 'info'),
    check('deposits', depositIncome, `${usd(dollars(depositIncome))} of bank deposits counted as new income`, 'Make sure these are not guest payments that are already recorded here.', 'transactions', 'info'),
    check('assumed', cents(report.summary.historicalAssumedIncome), `${usd(report.summary.historicalAssumedIncome || 0)} of older cash payments use assumed dates`, 'The payment date was taken from the arrival date.', 'lodging', 'info'),
  ].filter(Boolean);

  const s = report.summary, categoryTotals = kind => [...categoryMonths.values()].filter(item => item.kind === kind).map(item => ({ ...item, total: [...item.amounts.values()].reduce((sum, value) => sum + value, 0) })).sort((a, b) => b.total - a.total);
  const bold = value => ({ value, type: 'bold' }), money = value => ({ value, type: 'money' }), strong = value => ({ value, type: 'boldMoney' });
  const summaryRows = [[{ value: 'Riverpark RV Resort', type: 'title' }], [bold('Profit and loss, cash basis')], [`${longDate(from)} to ${longDate(to)}`], [],
    [bold('Income')], ...categoryTotals('income').map(item => [item.category, money(dollars(item.total))]), [bold('Total income'), strong(s.netRevenue)], [],
    [bold('Expenses')], ...categoryTotals('expense').map(item => [item.category, money(dollars(item.total))]), [bold('Total expenses'), strong(s.totalExpenses)], [],
    [bold('Net income'), strong(s.netIncome)], [], [{ value: 'Notes', type: 'bold' }],
    ['Income is counted when guests paid, including deposits for future stays.'], ['Transfers, credit-card payments and Stripe deposits are not income or expenses.'], ['Loans, equipment purchases and depreciation are not handled separately. Please review.'],
    ...(s.historicalAssumedIncome ? [[`Income includes ${usd(s.historicalAssumedIncome)} of older cash payments dated by arrival date.`]] : []),
    ...(report.excludedCurrencyCount ? [[`${report.excludedCurrencyCount} entries in other currencies are not included.`]] : []),
    ...(openItems.length ? [[`${openItems.length} items are still open and not in these totals. See the Open items sheet.`]] : [])];
  const monthRows = kind => categoryTotals(kind).map(item => [kind === 'income' ? 'Income' : 'Expense', item.category, ...months.map(month => dollars(item.amounts.get(month) || 0)), dollars(item.total)]);
  const monthTotal = (label, kind) => { const items = categoryTotals(kind); return [bold(label), '', ...months.map(month => strong(dollars(items.reduce((sum, item) => sum + (item.amounts.get(month) || 0), 0)))), strong(dollars(items.reduce((sum, item) => sum + item.total, 0)))]; };
  const text = (title, width) => ({ title, width }), date = title => ({ title, width: 12, type: 'date' }), amount = (title, width = 14) => ({ title, width, type: 'money' });
  const sheets = [
    { name: 'Summary', plain: true, columns: [{ width: 62 }, { width: 18 }], rows: summaryRows },
    { name: 'By month', columns: [text('Type', 10), text('Category', 30), ...months.map(month => amount(monthName(month), 13)), amount('Total')], rows: [...monthRows('income'), monthTotal('Total income', 'income'), ...monthRows('expense'), monthTotal('Total expenses', 'expense')] },
    { name: 'Expenses', columns: [text('Category', 28), date('Date'), text('Vendor', 30), text('Description', 36), amount('Amount'), text('Paid from', 26), text('Receipt', 22), text('Statement file', 34), text('Entry #', 9)], rows: expenses, totals: [4] },
    { name: 'Income', columns: [date('Date'), text('Customer', 30), text('Category', 26), amount('Amount'), text('Source', 18), text('Reservation #', 13), text('Description', 40), text('Document', 12)], rows: income, totals: [3] },
    { name: 'Vendors', note: 'Total paid to each vendor. Use this to check who may need a 1099.', columns: [text('Vendor', 34), text('Payments', 10), amount('Total paid'), amount('From bank'), amount('From credit card', 16), amount('Cash or other'), text('Categories', 44)],
      rows: [...vendors.values()].sort((a, b) => b.total - a.total).map(item => [item.name, item.count, dollars(item.total), dollars(item.bank), dollars(item.card), dollars(item.other), [...item.categories].sort().join(', ')]), totals: [2, 3, 4, 5] },
    { name: 'No receipt', note: 'Expenses included in the totals without a receipt on file.', columns: [date('Date'), text('Vendor', 32), text('Category', 28), amount('Amount'), text('Reason', 28), text('Paid from', 28)], rows: noReceipt, totals: [3] },
    { name: 'Transfers', note: 'Money moved between accounts. Not included in income or expenses.', columns: [date('Date'), text('Name', 34), text('Type', 24), amount('Amount'), text('Account or direction', 28), text('Source', 18), text('Statement file', 34)], rows: transfers },
    { name: 'Statements', columns: [text('Account', 34), text('Type', 12), date('From'), date('Through'), text('Lines', 8), text('Balances add up', 18), text('File', 10)], rows: statementRows },
    { name: 'Open items', note: openItems.length ? 'Not finished yet. These are NOT included in the totals unless they were approved earlier.' : 'Nothing is open for this period.', columns: [date('Date'), text('Name', 34), text('Type', 12), amount('Amount'), text('Status', 28), text('File', 36)], rows: openItems },
  ];
  const fileList = [...files.values()];
  const totals = { income: s.netRevenue, expenses: s.totalExpenses, net: s.netIncome };
  const receiptCount = fileList.filter(file => file.path.startsWith('Receipts/')).length;
  const readme = [`Riverpark RV Resort`, `Bookkeeping package: ${longDate(from)} to ${longDate(to)}`, '', `Income:      ${usd(totals.income)}`, `Expenses:    ${usd(totals.expenses)}`, `Net income:  ${usd(totals.net)}`, '',
    'WHAT IS INSIDE', '- Books.xlsx: profit and loss, totals by month, every expense and payment, vendor totals, and anything still open.', `- Receipts: ${receiptCount} receipt files, sorted by category.`, `- Statements: ${statementRows.length} bank and credit-card statements.`, '- Tax documents: any tax forms that were uploaded. Please check they belong to this period.', '',
    'Unzip the whole folder first. The "Open" links in Books.xlsx then open the matching file.', '', 'HOW IT WAS PREPARED', '- Cash basis: counted when money was received or paid.', '- Stripe payments are counted as gross guest payments, with fees listed as an expense. Stripe deposits to the bank are treated as transfers, so nothing is counted twice.', '- Prepared from the park\'s own records. It has not been reviewed by an accountant.', '',
    checks.length ? 'STILL OPEN' : 'STILL OPEN: nothing', ...checks.map(item => `- ${item.title}. ${item.detail}`), ''].join('\r\n');
  return { sheets, files: fileList, checks, readme, totals, counts: { receipts: receiptCount, statements: statementRows.length, taxDocuments: fileList.filter(file => file.path.startsWith('Tax documents/')).length, bytes: fileList.reduce((sum, file) => sum + file.size, 0) } };
}

export function registerTaxPackageRoutes(app, { pool, report, storage: suppliedStorage, bucket: suppliedBucket }) {
  const routes = bookkeepingRoutes(app);
  const config = bookkeepingStorageConfig();
  const bucket = suppliedBucket || config.bucket, storage = suppliedStorage || (config.options ? new S3Client(config.options) : null);
  async function load(query) {
    const finance = await report(query);
    const client = await pool.connect();
    try {
      if (!(await matchingReady(client))) throw Object.assign(new Error(`One-time setup needed: run ${MATCHING_MIGRATION} on the database.`), { statusCode: 503 });
      const data = await loadMatchData(client);
      const documents = await client.query('SELECT id,original_filename,mime_type,file_size_bytes,storage_key,document_type,processing_status,metadata,uploaded_at FROM bookkeeping_documents ORDER BY id');
      return { finance, result: buildTaxPackage({ ...data, documents: documents.rows, report: finance, today: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()) }) };
    } finally { client.release(); }
  }
  const title = ({ from, to }) => `Riverpark ${from.endsWith('-01-01') && to === `${from.slice(0, 4)}-12-31` ? from.slice(0, 4) : `${from} to ${to}`}`;

  routes.get('/api/bookkeeping/tax-package/summary', async (req, res) => {
    const { finance, result } = await load(req.query);
    res.json({ from: finance.from, to: finance.to, checks: result.checks, counts: result.counts, totals: result.totals, storageReady: Boolean(storage && bucket) });
  });
  routes.get('/api/bookkeeping/tax-package/books', async (req, res) => {
    const { finance, result } = await load(req.query);
    const workbook = await buildWorkbook(result.sheets.map(sheet => ({ ...sheet, rows: sheet.rows.map(row => row.map(value => value?.link ? 'On file' : value)) })));
    res.setHeader('Content-Disposition', `attachment; filename="${title(finance)} books.xlsx"`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(workbook);
  });
  routes.get('/api/bookkeeping/tax-package', async (req, res) => {
    const { finance, result } = await load(req.query);
    if (result.files.length && (!storage || !bucket)) return res.status(503).json({ message: config.error || 'Document storage is not configured.' });
    const workbook = await buildWorkbook(result.sheets), root = `${title(finance)} tax package`;
    res.setHeader('Content-Disposition', `attachment; filename="${root}.zip"`);
    res.setHeader('Cache-Control', 'no-store'); res.type('application/zip');
    const zip = new ZipWriter(chunk => new Promise((resolve, reject) => {
      if (res.destroyed) return reject(new Error('Download cancelled.'));
      res.write(chunk, error => error ? reject(error) : resolve());
    }));
    try {
      await zip.add(`${root}/Read me first.txt`, `\uFEFF${result.readme}`, { compress: true });
      await zip.add(`${root}/Books.xlsx`, workbook);
      const missing = [];
      for (const file of result.files) {
        let body;
        try {
          const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: file.storageKey }));
          const chunks = []; for await (const chunk of object.Body) chunks.push(chunk);
          body = Buffer.concat(chunks);
        } catch (error) { console.warn('Tax package file skipped', { documentId: file.documentId, code: error.name || error.code }); missing.push(file.path); continue; }
        await zip.add(`${root}/${file.path}`, body);
      }
      if (missing.length) await zip.add(`${root}/FILES THAT COULD NOT BE ADDED.txt`, `These files could not be read from storage. Open them in Bookkeeping > Files and send them separately:\r\n\r\n${missing.join('\r\n')}\r\n`, { compress: true });
      await zip.finish(); res.end();
    } catch (error) {
      // Headers are already sent. Break the download so a partial package never looks complete.
      if (!res.destroyed) console.warn('Tax package stopped:', error.message);
      res.destroy();
    }
  });
}
