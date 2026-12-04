export const paymentMonthKey = (id, month) => `${id}:${month}`;

export function staysInMonth(reservation, month) {
  const [year, number] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
  return (reservation.siteStays || []).some(stay => stay.arrival_date < next && stay.leave_date > `${month}-01`);
}

export function trackerMonths(year) {
  return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
}

export function trackerCell(reservation, month, statuses, payments) {
  const key = paymentMonthKey(reservation.id, month);
  const status = statuses.get(key);
  const payment = payments.get(key);
  return { paid: Boolean(status?.paid), updatedAt: status?.updatedAt ?? null,
    amount: payment?.amount || 0, paymentCount: payment?.paymentCount || 0,
    applicable: staysInMonth(reservation, month) || Boolean(status || payment) };
}
