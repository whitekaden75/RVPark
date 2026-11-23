export function pendingBankAmount(reservation) {
  return (reservation?.bankPayments || []).filter(payment => payment.status === 'pending')
    .reduce((total, payment) => total + Math.round(Number(payment.amount) * 100), 0) / 100;
}
