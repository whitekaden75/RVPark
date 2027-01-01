// Turns statements, receipts and Stripe payouts into one simple to-do list.
// Everything here is read-only: it suggests, and a person confirms.

const DAY = 86400000;
const dateKey = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const dayNumber = row => Math.round(Date.parse(dateKey(row.transaction_date)) / DAY);
const cents = value => Math.round(Number(value || 0) * 100);
const currency = row => String(row.currency || 'USD').trim().toUpperCase();
const lastFour = value => String(value || '').match(/\d{4}(?!.*\d)/)?.[0] || '';
const inactive = row => ['void', 'rejected'].includes(row.status);

export const isStatementRow = row => ['bank_statement', 'credit_card_statement'].includes(row.document_type);
// AI sometimes files a receipt as "other". Manual entries can also be a receipt's stand-in.
export const isReceiptRow = row => !isStatementRow(row) && row.document_type !== 'tax_document';

const NOISE = new Set(`the inc llc ltd corp co company store shop www com net org pos purchase purchases debit credit card checkcard
  visa mastercard amex auth authorized authorization recurring payment payments pmt online ach web ppd ccd tel withdrawal transaction
  trans usa us on at of and for id ref no des indn bill billpay autopay
  al ak az ar ca ct de fl ga hi ia il in ks ky la ma md me mi mn mo ms mt nc nd ne nh nj nm nv ny oh ok or pa ri sc sd tn tx ut va vt wa wi wv wy`.split(/\s+/));
const ALIASES = [
  [/\bamzn\w*|\bamz\b|\bamazon\w*/g, 'amazon'], [/\bwal ?mart\b|\bwm supercenter\b|\bwmt\b/g, 'walmart'],
  [/\bhome ?depot\b/g, 'homedepot'], [/\blowe s\b/g, 'lowes'], [/\bcostco (whse|wholesale)\b/g, 'costco'], [/\bmkt(pl|place)?\b|\bmktp\b/g, ''],
];
const wordCache = new WeakMap();

export function merchantWords(value) {
  let text = String(value || '').toLowerCase().replace(/['’]/g, '')
    // Card processors put their own name before the store's.
    .replace(/^\s*(sq|tst|pp|paypal|sp|py|ic|dd|cke|fsp|bt)\s*\*+\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ');
  for (const [pattern, name] of ALIASES) text = text.replace(pattern, name);
  const all = text.split(/\s+/).filter(Boolean);
  const useful = all.filter(word => word.length > 1 && !/\d/.test(word) && !NOISE.has(word));
  return useful.length ? useful : all.filter(word => word.length > 1 && !/^\d+$/.test(word));
}
function words(row) {
  if (!wordCache.has(row)) wordCache.set(row, merchantWords(row.vendor));
  return wordCache.get(row);
}

// Words like a town name appear after many different stores, so they say nothing
// about which store it was.
export function commonWords(rows) {
  const leaders = new Map();
  for (const row of rows) {
    const [first, ...rest] = words(row);
    for (const word of new Set(rest)) {
      if (word === first) continue;
      if (!leaders.has(word)) leaders.set(word, new Set());
      leaders.get(word).add(first);
    }
  }
  return new Set([...leaders].filter(([, firsts]) => firsts.size >= 3).map(([word]) => word));
}

export function merchantSimilarity(left, right, common = new Set()) {
  const trim = list => { const kept = list.filter((word, index) => index === 0 || !common.has(word)); return kept.length ? kept : list; };
  const a = trim(left), b = trim(right);
  if (!a.length || !b.length) return 0;
  const [short, long] = [a.join(''), b.join('')].sort((x, y) => x.length - y.length);
  if (short === long) return 1;
  if (short.length >= 5 && long.startsWith(short)) return 1;
  const same = (x, y) => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  const overlap = few.filter(word => many.some(other => same(word, other))).length / few.length;
  return same(a[0], b[0]) && a[0].length >= 3 ? Math.max(overlap, 0.7) : overlap;
}

const sameDirection = (statement, receipt) => statement.transaction_type === receipt.transaction_type ||
  // Banks list a store refund as a plain credit.
  (['income', 'refund'].includes(statement.transaction_type) && receipt.transaction_type === 'refund');

// Bills are often paid weeks after the invoice date; store purchases post within days.
const dateWindow = receipt => receipt.document_type === 'invoice' ? { before: 60, after: 5 } : { before: 10, after: 3 };

export function scoreReceipt(statement, receipt, common) {
  if (currency(statement) !== currency(receipt) || !sameDirection(statement, receipt)) return null;
  if (!validDate(dateKey(statement.transaction_date)) || !validDate(dateKey(receipt.transaction_date))) return null;
  const paid = cents(statement.total), billed = cents(receipt.total);
  if (paid <= 0 || billed <= 0) return null;
  const { before, after } = dateWindow(receipt);
  const days = dayNumber(statement) - dayNumber(receipt);
  if (days > before || days < -after) return null;
  const similarity = merchantSimilarity(words(statement), words(receipt), common);
  const difference = paid - billed;
  const cardA = lastFour(statement.payment_account), cardB = lastFour(receipt.payment_account);
  // A debit card's number is never the checking account's number, so only a
  // credit-card statement can contradict the card printed on a receipt.
  const wrongCard = statement.document_type === 'credit_card_statement' && cardA && cardB && cardA !== cardB;
  const closeness = 1 - Math.min(1, Math.abs(days) / before);
  if (difference === 0) {
    // One shared word later in the name ("pool", "supply") is a hint, not proof.
    const strong = similarity >= 0.6 && !wrongCard;
    if (!strong && similarity < 0.5 && Math.abs(days) > 5) return null;
    return { strong, difference, days, similarity, score: 0.6 + similarity * 0.25 + closeness * 0.1 + (cardA && cardA === cardB ? 0.05 : 0) - (wrongCard ? 0.2 : 0),
      reason: wrongCard ? `Same amount, but the receipt shows a different card (${cardB}).`
        : strong ? (days === 0 ? 'Same amount, store and day.' : `Same amount and store, ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} apart.`)
          : 'Same amount and close dates, but the names look different.' };
  }
  // Tips and card surcharges make the bank amount a little higher than the receipt.
  const tip = difference > 0 && difference <= billed * 0.35;
  const tax = receipt.tax != null && Math.abs(difference) === cents(receipt.tax);
  const small = Math.abs(difference) <= 100;
  if (similarity < 0.6 || wrongCard || !(tip || tax || small)) return null;
  return { strong: false, difference, days, similarity, score: 0.25 + similarity * 0.2 + closeness * 0.1 - Math.min(0.1, Math.abs(difference) / billed / 4),
    reason: tax ? 'Same store. The difference equals the tax.' : tip ? 'Same store. The bank amount is higher. Was there a tip or fee?' : 'Same store, but the amounts are slightly different.' };
}

// Leftover receipts worth asking ChatGPT about: close in amount and date, the exact
// amount with a date that may be misread, or the same store with another amount.
export function aiCandidates(statement, receipts, common) {
  const found = [];
  for (const receipt of receipts) {
    if (currency(statement) !== currency(receipt) || !sameDirection(statement, receipt)) continue;
    const paid = cents(statement.total), billed = cents(receipt.total);
    if (paid <= 0 || billed <= 0) continue;
    const dated = validDate(dateKey(receipt.transaction_date)), days = dated ? dayNumber(statement) - dayNumber(receipt) : 0;
    const gap = Math.abs(paid - billed) / Math.max(paid, billed);
    if (gap ? days < -14 || days > 120 || (gap > 0.35 && merchantSimilarity(words(statement), words(receipt), common) < 0.5) : Math.abs(days) > 400) continue;
    found.push({ receipt, score: gap + (dated ? Math.min(1, Math.abs(days) / 120) : 0.5) });
  }
  return found.sort((a, b) => a.score - b.score || Number(a.receipt.id) - Number(b.receipt.id)).slice(0, 10).map(item => item.receipt);
}

// Give each receipt to at most one statement line, best pairs first.
function assign(pairs) {
  pairs.sort((a, b) => b.score - a.score || Math.abs(a.days) - Math.abs(b.days) || a.order - b.order);
  const takenLines = new Map(), takenOthers = new Map();
  for (const pair of pairs) {
    if (takenLines.has(pair.line) || takenOthers.has(pair.other)) continue;
    takenLines.set(pair.line, pair); takenOthers.set(pair.other, pair);
  }
  // A pair is only certain when nothing equally good was left over on either side.
  for (const pair of takenLines.values()) {
    pair.sure = pair.strong && !pairs.some(rival => rival !== pair && rival.strong && rival.score >= pair.score - 0.08 &&
      ((rival.line === pair.line && !takenOthers.has(rival.other)) || (rival.other === pair.other && !takenLines.has(rival.line))));
  }
  return takenLines;
}

// Remember how this store was categorized before. "Check 1042" says nothing about the payee.
const typicalCategories = (rows, common) => {
  const history = new Map();
  const keyFor = row => {
    const useful = words(row).filter((word, index) => index === 0 || !common.has(word)).slice(0, 2);
    return !useful.length || ['check', 'deposit', 'transfer'].includes(useful[0]) ? null : `${row.transaction_type}|${useful.join(' ')}`;
  };
  for (const row of rows) {
    const key = row.status === 'approved' && row.category ? keyFor(row) : null;
    if (!key) continue;
    if (!history.has(key)) history.set(key, new Map());
    const counts = history.get(key), item = counts.get(row.category) || { count: 0, latest: '' };
    item.count++; item.latest = [item.latest, dateKey(row.transaction_date)].sort().at(-1); counts.set(row.category, item);
  }
  return row => {
    const counts = history.get(keyFor(row));
    return counts ? [...counts].sort((a, b) => b[1].count - a[1].count || b[1].latest.localeCompare(a[1].latest))[0][0] : null;
  };
};

export const brief = row => ({
  id: String(row.id), documentId: row.document_id == null ? null : String(row.document_id), filename: row.source_filename || null,
  date: dateKey(row.transaction_date) || null, vendor: row.vendor || null, description: row.description || null,
  amount: Number(row.total || 0), currency: currency(row), type: row.transaction_type, category: row.category || null,
  account: row.payment_account || null, status: row.status, documentType: row.document_type || null,
});

function findDuplicates(rows, resolve) {
  const groups = new Map(), duplicates = new Map();
  for (const row of rows) {
    if (!validDate(dateKey(row.transaction_date)) || cents(row.total) <= 0 || !words(row).length) continue;
    const statement = isStatementRow(row);
    if (!statement && !isReceiptRow(row)) continue;
    const key = [statement ? row.document_type : 'receipt', dateKey(row.transaction_date), cents(row.total), currency(row), row.transaction_type, words(row).join(' ')].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const items of groups.values()) {
    if (items.length < 2) continue;
    // Already matched entries come first, so a new copy is flagged rather than the original.
    // The same purchase can really happen twice in one file. Compare the first
    // copy in one file with the first copy in another, the second with the second...
    const seen = new Map(), nth = new Map();
    for (const row of [...items].sort((a, b) => Number(inactive(b)) - Number(inactive(a)) || Number(b.status === 'approved') - Number(a.status === 'approved') || Number(a.id) - Number(b.id))) {
      const document = String(row.document_id ?? `manual-${row.id}`), count = (nth.get(document) || 0) + 1;
      nth.set(document, count);
      const originals = seen.get(count) || [];
      const original = originals.find(other => !isStatementRow(row) || !lastFour(other.payment_account) || !lastFour(row.payment_account) || lastFour(other.payment_account) === lastFour(row.payment_account));
      if (original && !inactive(row) && !row.duplicate_reviewed && String(resolve(original)?.id) !== String(row.id)) duplicates.set(String(row.id), original);
      else seen.set(count, [...originals, row]);
    }
  }
  return duplicates;
}

// Follow matches to the entry that counts in the books, and gather its paperwork.
export function resolveEvidence(rows, links) {
  const byId = new Map(rows.map(row => [String(row.id), row]));
  const linkByDuplicate = new Map(links.map(link => [String(link.duplicate_transaction_id), link]));
  const resolve = row => {
    const visited = new Set();
    while (row && inactive(row)) {
      const link = linkByDuplicate.get(String(row.id));
      if (!link?.keeper_transaction_id || visited.has(String(row.id))) return null;
      visited.add(String(row.id)); row = byId.get(String(link.keeper_transaction_id));
    }
    return row || null;
  };
  const evidence = new Map();
  for (const row of rows) {
    const entry = resolve(row);
    if (!entry) continue;
    const key = String(entry.id);
    if (!evidence.has(key)) evidence.set(key, []);
    evidence.get(key).push(row);
  }
  return { byId, linkByDuplicate, resolve, evidence };
}

export function buildMatchBoard({ rows = [], links = [], payouts = [] }) {
  const { linkByDuplicate, resolve, evidence } = resolveEvidence(rows, links);
  const linked = rows.filter(row => !inactive(row) || linkByDuplicate.has(String(row.id)));
  const duplicateOf = findDuplicates(linked, resolve);
  const common = commonWords(rows.filter(isStatementRow));
  const usualCategory = typicalCategories(rows, common);

  // One line per statement transaction that is still part of the books.
  const lines = [], claimedEntries = new Set(), payoutById = new Map(payouts.map(row => [String(row.id), row]));
  for (const row of rows.filter(isStatementRow)) {
    const link = linkByDuplicate.get(String(row.id));
    if (inactive(row) && !link) continue;
    if (inactive(row) && link.stripe_activity_id) {
      const payout = payoutById.get(String(link.stripe_activity_id));
      lines.push({ row, entry: null, receipts: [], stripe: { id: String(link.stripe_activity_id), date: payout ? payoutDate(payout) : null, amount: payout ? Math.abs(Number(payout.amount_cents)) / 100 : Number(row.total) } });
      continue;
    }
    const entry = resolve(row);
    if (!entry || claimedEntries.has(String(entry.id)) || (inactive(row) && isStatementRow(entry))) continue;
    claimedEntries.add(String(entry.id));
    lines.push({ row, entry, receipts: evidence.get(String(entry.id)).filter(isReceiptRow), stripe: null });
  }

  const matchedEntries = new Set(lines.filter(line => line.entry).map(line => String(line.entry.id)));
  const looseReceipts = rows.filter(row => !inactive(row) && isReceiptRow(row) && !matchedEntries.has(String(row.id)));
  const availableReceipts = looseReceipts.filter(row => !row.receipt_exception && !duplicateOf.has(String(row.id)));
  const receiptsByDay = new Map();
  for (const row of availableReceipts) {
    if (!validDate(dateKey(row.transaction_date))) continue;
    const day = dayNumber(row);
    if (!receiptsByDay.has(day)) receiptsByDay.set(day, []);
    receiptsByDay.get(day).push(row);
  }
  const needsPartner = line => line.entry && !line.receipts.length && !duplicateOf.has(String(line.row.id)) && !line.entry.receipt_exception &&
    (line.entry.transaction_type === 'expense' || (line.entry.status === 'pending' && ['income', 'refund'].includes(line.entry.transaction_type)));
  const receiptPairs = [], options = new Map();
  let order = 0;
  for (const line of lines.filter(needsPartner)) {
    if (!validDate(dateKey(line.row.transaction_date))) continue;
    const day = dayNumber(line.row), found = [];
    for (let at = day - 60; at <= day + 5; at++) for (const receipt of receiptsByDay.get(at) || []) {
      const result = scoreReceipt(line.row, receipt, common);
      if (result) found.push({ ...result, line, other: receipt, order: order++ });
    }
    options.set(line, found); receiptPairs.push(...found);
  }
  const receiptMatches = assign(receiptPairs);

  // Stripe deposits are already counted as guest payments.
  const usedPayouts = new Set(links.map(link => link.stripe_activity_id).filter(Boolean).map(String));
  const openPayouts = payouts.filter(row => !usedPayouts.has(String(row.id)) && Number(row.amount_cents) < 0);
  const payoutPairs = [];
  for (const line of lines) {
    if (!line.entry || line.receipts.length || duplicateOf.has(String(line.row.id)) || line.entry.receipt_exception || line.row.document_type !== 'bank_statement') continue;
    if (!['income', 'transfer'].includes(line.entry.transaction_type) || line.row.money_direction === 'out' || !validDate(dateKey(line.row.transaction_date))) continue;
    if (line.entry.transaction_type === 'transfer' && line.entry.status === 'approved') continue;
    for (const payout of openPayouts) {
      if (Math.abs(Number(payout.amount_cents)) !== cents(line.row.total) || String(payout.currency).toUpperCase() !== currency(line.row)) continue;
      const days = dayNumber(line.row) - Math.round(Date.parse(payoutDate(payout)) / DAY);
      if (days < -5 || days > 7) continue;
      payoutPairs.push({ line, other: payout, strong: true, days, score: 1 - Math.abs(days) / 100, order: order++ });
    }
  }
  const payoutMatches = assign(payoutPairs);

  const suggestedReceipts = new Set();
  const outputLines = lines.map(line => {
    const { row, entry, receipts, stripe } = line;
    const base = { ...brief(row), entryId: entry ? String(entry.id) : null, status: entry ? entry.status : 'approved', type: entry ? entry.transaction_type : 'transfer', category: entry?.category || null,
      exception: entry?.receipt_exception || null, receipts: receipts.map(item => ({ ...brief(item), ...(linkByDuplicate.get(String(item.id))?.previous_values?.kind === 'reimbursement' ? { paidBack: true } : {}) })), stripe, suggestion: null, others: [], state: 'done' };
    base.suggestedCategory = entry ? usualCategory(row) || receipts.find(item => item.category)?.category || entry.category || null : null;
    if (!entry) return base;
    const duplicate = duplicateOf.get(String(row.id));
    if (duplicate) return { ...base, state: 'duplicate', duplicateOf: brief(duplicate) };
    const approved = entry.status === 'approved', type = entry.transaction_type;
    const payout = payoutMatches.get(line);
    if (payout) return { ...base, state: payout.sure ? 'sure' : 'check', suggestion: { kind: 'stripe', id: String(payout.other.id), date: payoutDate(payout.other), amount: Math.abs(Number(payout.other.amount_cents)) / 100,
      reason: approved ? 'This was recorded as new income, but it is a Stripe deposit. Those guest payments are already counted.' : 'Stripe deposit. These guest payments are already counted.' } };
    if (approved && (type !== 'expense' || receipts.length || entry.receipt_exception)) return base;
    if (!validDate(dateKey(row.transaction_date)) || !row.vendor?.trim() || cents(row.total) <= 0) return { ...base, state: 'check', suggestion: { kind: 'fix', reason: 'The date, name or amount could not be read. Edit this line to fix it.' } };
    if (receipts.length) return { ...base, state: 'sure', suggestion: { kind: 'approve', reason: 'Already matched. Confirm to add it to your books.' } };
    if (entry.receipt_exception) return { ...base, state: 'sure', suggestion: { kind: 'approve', reason: 'Confirm to add it to your books.' } };
    const match = receiptMatches.get(line);
    const describe = item => ({ kind: 'receipt', ...brief(item.other), difference: item.difference / 100, reason: item.reason });
    if (match) {
      suggestedReceipts.add(String(match.other.id));
      const others = (options.get(line) || []).filter(item => item !== match).sort((a, b) => b.score - a.score).slice(0, 4).map(describe);
      return { ...base, suggestedCategory: usualCategory(row) || match.other.category || entry.category || null, state: match.sure ? 'sure' : 'check', suggestion: describe(match), others };
    }
    if (type === 'transfer') return { ...base, state: 'sure', suggestion: { kind: 'transfer', reason: 'Money moving between accounts. Not income or an expense.' } };
    if (type !== 'expense') return { ...base, state: 'check', suggestion: { kind: 'deposit', reason: /\bstripe\b/i.test(`${row.vendor} ${row.description}`) ? 'This looks like a Stripe deposit, which is already counted as guest payments.' : type === 'refund' ? 'Money back from a store or vendor?' : 'Where did this money come from?' } };
    return { ...base, state: 'missing', others: (options.get(line) || []).sort((a, b) => b.score - a.score).slice(0, 4).map(describe) };
  });

  // Lines the rules could not settle: show what ChatGPT suggested, or whether it has anything new to check.
  const ruleReceipts = new Set([...receiptMatches.values()].map(match => String(match.other.id)));
  const leftovers = new Map(availableReceipts.filter(row => !ruleReceipts.has(String(row.id))).map(row => [String(row.id), row]));
  const unsettled = lines.map((line, index) => ({ row: line.row, output: outputLines[index] })).filter(item => item.output.state === 'missing');
  for (const { row, output } of unsettled) {
    const picked = (row.ai_match?.receiptIds || []).map(id => leftovers.get(String(id)));
    if (!picked.length || !picked.every(receipt => receipt && currency(receipt) === currency(row) && sameDirection(row, receipt))) continue;
    for (const receipt of picked) { leftovers.delete(String(receipt.id)); suggestedReceipts.add(String(receipt.id)); }
    const total = picked.reduce((sum, receipt) => sum + cents(receipt.total), 0), card = lastFour(row.payment_account);
    const other = row.document_type === 'credit_card_statement' && card && picked.map(receipt => lastFour(receipt.payment_account)).find(value => value && value !== card);
    Object.assign(output, { state: 'check', suggestedCategory: usualCategory(row) || picked.find(receipt => receipt.category)?.category || output.category || null,
      suggestion: { kind: 'receipt', ...brief(picked[0]), amount: total / 100, receiptIds: picked.map(receipt => String(receipt.id)), receipts: picked.map(brief), difference: (cents(row.total) - total) / 100,
        ai: row.ai_match.confidence === 'likely' ? 'likely' : 'possible', reason: `${row.ai_match.reason || ''}${other ? ` The receipt shows a different card (${other}).` : ''}`.trim() } });
  }
  for (const { row, output } of unsettled) {
    if (output.state !== 'missing') continue;
    const candidates = aiCandidates(row, leftovers.values(), common).map(receipt => String(receipt.id)), seen = new Set((row.ai_match?.seen || []).map(String));
    output.aiReceipts = candidates.filter(id => !seen.has(id));
    output.aiChecked = candidates.length > 0 && !output.aiReceipts.length;
  }

  const receipts = looseReceipts.map(row => {
    const duplicate = duplicateOf.get(String(row.id));
    return { ...brief(row), exception: row.receipt_exception || null, suggested: suggestedReceipts.has(String(row.id)), duplicateOf: duplicate ? brief(duplicate) : null,
      suggestedCategory: usualCategory(row) || row.category || null, state: duplicate ? 'duplicate' : row.receipt_exception && row.status === 'approved' ? 'done' : 'open' };
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  outputLines.sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id));
  const count = state => outputLines.filter(line => line.state === state).length;
  return {
    lines: outputLines, receipts,
    counts: { total: outputLines.length, done: count('done'), sure: count('sure'), check: count('check'), missing: count('missing'),
      duplicates: count('duplicate') + receipts.filter(row => row.state === 'duplicate').length, looseReceipts: receipts.filter(row => row.state === 'open' && !row.suggested).length },
  };
}

export function payoutDate(row) {
  // Stripe's available date for a payout is the day it is expected at the bank.
  const value = row.available_at || row.occurred_at;
  return new Date(value).toISOString().slice(0, 10);
}

const accountName = rows => {
  const counts = new Map();
  for (const row of rows) { const name = row.payment_account?.trim(); if (name) counts.set(name, (counts.get(name) || 0) + 1); }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
};

// Which statements are on file, whether every line was read, and which months are missing.
export function statementCoverage({ documents = [], rows = [], today }) {
  const byDocument = new Map();
  for (const row of rows) {
    if (row.document_id == null) continue;
    const key = String(row.document_id);
    if (!byDocument.has(key)) byDocument.set(key, []);
    byDocument.get(key).push(row);
  }
  const accounts = new Map();
  const statements = documents.filter(doc => ['bank_statement', 'credit_card_statement'].includes(doc.document_type)).map(doc => {
    const info = doc.metadata?.statement || {};
    // Entries removed by "Reset entries" belong to an earlier read of the same file.
    const reset = new Set((doc.metadata?.transaction_reset_history || []).flatMap(item => (item.entries || []).map(entry => String(entry.id))));
    const own = (byDocument.get(String(doc.id)) || []).filter(row => !reset.has(String(row.id)));
    const dates = own.map(row => dateKey(row.transaction_date)).filter(validDate).sort();
    const start = validDate(info.periodStart || '') ? info.periodStart : dates[0] || null;
    const end = validDate(info.periodEnd || '') ? info.periodEnd : dates.at(-1) || null;
    const name = info.accountName || accountName(own) || '';
    const last4 = lastFour(info.accountLast4) || lastFour(accountName(own));
    const card = doc.document_type === 'credit_card_statement';
    return { id: String(doc.id), filename: doc.original_filename, type: doc.document_type, start, end, lineCount: own.length,
      account: name || (card ? 'Credit card' : 'Bank account'), accountKey: last4 ? `${card ? 'card' : 'bank'}-${last4}` : `${card ? 'card' : 'bank'}-${name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`,
      last4, ...statementBalance(info, own, card) };
  });
  for (const statement of statements) {
    if (!statement.start || !statement.end || statement.start > statement.end) continue;
    if (!accounts.has(statement.accountKey)) accounts.set(statement.accountKey, { key: statement.accountKey, name: statement.account, type: statement.type, last4: statement.last4, days: new Set() });
    const { days } = accounts.get(statement.accountKey);
    const last = Math.min(Date.parse(statement.end), Date.parse(statement.start) + 400 * DAY);
    for (let at = Date.parse(statement.start); at <= last; at += DAY) days.add(new Date(at).toISOString().slice(0, 10));
  }
  const months = year => Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
  return { statements, accountsFor(year) {
    return [...accounts.values()].map(({ days, ...account }) => ({ ...account, months: months(year).map(month => {
      const total = new Date(Date.UTC(Number(year), Number(month.slice(5)), 0)).getUTCDate();
      const covered = Array.from({ length: total }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`).filter(day => days.has(day)).length;
      // A statement for the current month does not exist yet.
      return { month, status: covered >= total * 0.7 ? 'full' : month >= today.slice(0, 7) ? 'upcoming' : covered ? 'part' : 'none' };
    }) })).filter(account => account.months.some(month => ['full', 'part'].includes(month.status)));
  } };
}

function statementBalance(info, rows, card) {
  if (info.openingBalance == null || info.closingBalance == null || !rows.length) return { balanced: null, difference: null };
  let net = 0;
  for (const row of rows) {
    const direction = row.money_direction || { expense: 'out', income: 'in', refund: 'in' }[row.transaction_type];
    if (!direction) return { balanced: null, difference: null };
    net += direction === 'in' ? cents(row.total) : -cents(row.total);
  }
  // Paying a card down lowers its balance; a deposit raises a bank balance.
  const expected = (cents(info.closingBalance) - cents(info.openingBalance)) * (card ? -1 : 1);
  const difference = (expected - net) / 100;
  return { balanced: difference === 0, difference };
}
