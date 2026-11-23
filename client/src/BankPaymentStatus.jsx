import { pendingBankAmount } from "./bank-payment-status.js";

const money = value => Number(value || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });

export default function BankPaymentStatus({ reservation }) {
  const pending = pendingBankAmount(reservation);
  const failed = (reservation?.bankPayments || []).filter(payment => payment.status === "failed");
  if (!pending && !failed.length) return null;
  return <div className="bank-payment-status" role="status">
    {pending > 0 ? <div className="message bank-payment-pending">
      <strong>Payment submitted — {money(pending)} pending bank approval</strong>
      <p>Paid with a connected bank account (ACH). The bank is still processing this payment, which can take several business days. It will update automatically when approved.</p>
      <p>This amount is tracked as pending and is not yet included in cleared payment totals. Do not submit this payment again while it is pending.</p>
    </div> : null}
    {failed.map(payment => <div key={payment.id} className="message error">
      <strong>Connected bank account payment failed — {money(payment.amount)}</strong>
      <p>This bank payment did not clear. Please arrange another payment or contact the office.</p>
    </div>)}
  </div>;
}
