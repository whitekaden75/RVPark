const money = value => Number(value).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const monthlyPaymentStorageKey = id => `rvpark-monthly-office-payment-${id}`;

export function monthLabel(month) {
  return /^\d{4}-\d{2}$/.test(month || "")
    ? new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
    : "";
}

export function nextBillingMonth(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw new Error('Choose the electricity month before preparing a text.');
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 7);
}

export function getElectricityAllowance(month) {
  const calendarMonth = Number(String(month).slice(5, 7));
  return calendarMonth >= 5 && calendarMonth <= 10 ? 75 : 0;
}

export function calculateElectricityCharge(usage, month) {
  return usage == null ? null : Math.round(Math.max(Number(usage) * 0.17 - getElectricityAllowance(month), 0) * 100) / 100;
}

export function paymentTenderLabel(payment) {
  const type = payment.tenderType || String(payment.note || "").match(/\bTender:\s*(cash|check|card)\b/i)?.[1]?.toLowerCase();
  if (type === "cash") return "Cash";
  if (type === "check") {
    const number = payment.checkNumber || String(payment.note || "").match(/Check number:\s*(.*?)\. Tender:/)?.[1];
    return number ? `Check #${number}` : "Check";
  }
  return payment.paymentSource === "office_card_reader" ? "Office card payment" : "Online payment";
}

export function monthlyPaymentPayload(form, today) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(form.amount)) || !Number.isFinite(Number(form.amount)) || Number(form.amount) <= 0) {
    throw new Error("Enter the amount received, greater than zero, with up to two decimal places.");
  }
  if (!["cash", "check"].includes(form.tenderType)) throw new Error("Choose cash or check.");
  const checkNumber = String(form.checkNumber || "").trim();
  if (form.tenderType === "check" && !checkNumber) throw new Error("Enter the check number.");
  if (!form.paymentDate || form.paymentDate > today) throw new Error("Choose a payment date that is today or earlier.");
  if (!/^\d{4}-\d{2}$/.test(form.paymentMonth || "")) throw new Error("Choose the month this payment covers.");
  return { amount: Number(form.amount).toFixed(2), tenderType: form.tenderType,
    checkNumber: form.tenderType === "check" ? checkNumber : "",
    paymentDate: form.paymentDate, paymentMonth: form.paymentMonth, note: (form.note || "").trim() };
}

export async function saveMonthlyOfficePayment({ reservationId, payload, request, storage }) {
  const key = monthlyPaymentStorageKey(reservationId);
  // Persist the same request before sending so a lost response/reload can be retried safely.
  storage.setItem(key, JSON.stringify(payload));
  const result = await request(`/reservations/${reservationId}/monthly-office-payments`, {
    method: "POST", body: JSON.stringify(payload)
  });
  try { storage.removeItem(key); } catch {}
  return result;
}

export async function prepareMonthlyPaymentText({ reservation, amount, useCustomAmount = false, paymentMonth, payment, request, baseUrl }) {
  if (!String(reservation.phone_number || "").trim()) throw new Error("Add a mobile number to this booking before texting.");
  let body;
  if (payment) {
    const lines = ["Riverpark RV Resort", `Hi ${reservation.first_name || "there"}, we received ${money(payment.totalAmount ?? payment.amount)} by ${paymentTenderLabel(payment).toLowerCase()}${
      payment.paymentMonth ? ` for ${monthLabel(payment.paymentMonth)}` : ""
    }.`];
    if (Number(payment.processingFee) > 0) lines.push(`Rent/utilities payment: ${money(payment.amount)}`, `Bank processing fee: ${money(payment.processingFee)}`);
    lines.push(`Payment date: ${payment.paymentDate}. Thank you!`);
    body = lines.join('\n');
  } else {
    const rentMonth = nextBillingMonth(paymentMonth);
    const statement = await request(`/reservations/${reservation.id}/monthly-statement?month=${encodeURIComponent(paymentMonth)}&rentMonth=${encodeURIComponent(rentMonth)}`);
    if (statement?.rent == null || !Number.isFinite(Number(statement.total))) throw new Error("Set the guest's seasonal rent before preparing a statement.");
    const requestedAmount = Number(useCustomAmount ? amount : statement.total);
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) throw new Error("Enter the monthly payment amount before preparing a text.");
    const link = await request(`/reservations/${reservation.id}/payment-links`, {
      method: "POST", body: JSON.stringify({ customAmount: requestedAmount.toFixed(2),
        description: `Rent for ${monthLabel(rentMonth)} and electricity for ${monthLabel(paymentMonth)}`, baseUrl })
    });
    if (!link?.paymentUrl) throw new Error("The payment link could not be prepared. Please try again.");
    const lines = ["Riverpark RV Resort", `Hi ${reservation.first_name || "there"}, your rent for ${monthLabel(rentMonth)} is ready:`,
      `Rent for ${monthLabel(rentMonth)} (${statement.season} rate): ${money(statement.rent)}`];
    for (const charge of statement.recurringCharges || []) lines.push(`${charge.description}: ${money(charge.amount)}`);
    for (const reading of statement.meterReadings || []) {
      if (reading.previous_reading != null && reading.usage_kwh != null
        && Math.abs(Number(reading.reading) - Number(reading.previous_reading) - Number(reading.usage_kwh)) < 0.001) {
        lines.push(`Meter ${reading.reading_date}: ${reading.previous_reading} to ${reading.reading} = ${reading.usage_kwh} kWh`);
      } else if (reading.usage_kwh != null) {
        lines.push(`Meter ${reading.reading_date}: ${reading.reading}; saved usage ${reading.usage_kwh} kWh`);
      } else lines.push(`Meter ${reading.reading_date}: ${reading.reading} (baseline; usage not yet available)`);
    }
    const allowance = Number(statement.electricAllowance ?? getElectricityAllowance(paymentMonth));
    lines.push(statement.usage == null ? `Electricity for ${monthLabel(paymentMonth)}: no usage charge recorded.`
      : `Electricity for ${monthLabel(paymentMonth)} (${statement.usage} kWh at $${Number(statement.electricRate ?? 0.17).toFixed(2)}${allowance > 0 ? `, less ${money(allowance)} summer allowance` : ''}): ${money(statement.electricCharge)}`);
    if (useCustomAmount && requestedAmount !== Number(statement.total)) lines.push(`Statement total: ${money(statement.total)}`, `Requested payment: ${money(requestedAmount)}`);
    const fee = Number(link.bankProcessingFee || 0);
    lines.push(`Cash/check in office total: ${money(link.cashAmount ?? requestedAmount)}.`,
      `Cash and check are accepted in our office with no processing fee.`);
    if (fee > 0) lines.push(`Online bank processing fee: ${money(fee)}.`, `Total if paying online by bank: ${money(link.bankAmount)}.`);
    else lines.push(`Online bank total: ${money(link.bankAmount ?? requestedAmount)}.`);
    lines.push(`Pay securely by bank account: ${link.paymentUrl}`);
    body = lines.join("\n");
  }
  // This returns a draft only. The existing message composer owns the explicit Send action.
  return { to: reservation.phone_number, body };
}
