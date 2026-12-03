import { conflict, notFound } from '@ryh/http';
import { formatMoney } from '../../shared/money';
import type { OrderDetail } from './order-view';

/** A receipt for one successful payment (each installment gets its own). */
export function buildReceipt(detail: OrderDetail, paymentId: string) {
  const payment = detail.payments.find((p) => p.id === paymentId);
  if (!payment) throw notFound('Payment not found', 'payment_not_found');
  if (payment.status !== 'succeeded' || !payment.receiptNumber) {
    throw conflict('There is no receipt for a payment that has not gone through', 'no_receipt');
  }
  const { order } = detail;
  const installment = detail.installments.find((i) => i.id === payment.installmentId);
  const refunded = detail.refunds
    .filter((r) => r.paymentId === payment.id && r.status === 'succeeded')
    .reduce((sum, r) => sum + r.amount, 0);
  return {
    receiptNumber: payment.receiptNumber,
    paidAt: payment.succeededAt,
    orderReference: order.reference,
    billedTo: order.email,
    currency: payment.currency,
    amount: payment.amount,
    amountFormatted: formatMoney(payment.amount, payment.currency),
    refunded,
    refundedFormatted: refunded > 0 ? formatMoney(refunded, payment.currency) : null,
    paymentMethod:
      payment.provider === 'paystack'
        ? 'Paystack'
        : payment.provider === 'stripe'
          ? 'Card (Stripe)'
          : 'Test payment',
    installment:
      order.installmentCount > 1 && installment
        ? { number: installment.number, count: order.installmentCount }
        : null,
    lines: detail.lines.map((line) => ({
      name: line.name,
      amount: line.total,
      amountFormatted: formatMoney(line.total, order.currency),
    })),
    /** Credit used on the order (taken off the first payment). */
    creditApplied: order.creditApplied,
    creditAppliedFormatted:
      order.creditApplied > 0 ? formatMoney(order.creditApplied, order.currency) : null,
    orderTotal: order.total,
    orderTotalFormatted: formatMoney(order.total, order.currency),
  };
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A printable receipt page ("Download receipt" → the browser's Save as PDF). */
export function renderReceiptHtml(receipt: ReturnType<typeof buildReceipt>): string {
  const rows = receipt.lines
    .map(
      (l) => `<tr><td>${escape(l.name)}</td><td class="r">${escape(l.amountFormatted)}</td></tr>`,
    )
    .join('');
  const credit =
    receipt.creditAppliedFormatted && (!receipt.installment || receipt.installment.number === 1)
      ? `<tr><td>Credit applied</td><td class="r">−${escape(receipt.creditAppliedFormatted)}</td></tr>`
      : '';
  const part = receipt.installment
    ? `<p>Installment ${receipt.installment.number} of ${receipt.installment.count} · order total ${escape(receipt.orderTotalFormatted)}</p>`
    : '';
  const refund = receipt.refundedFormatted
    ? `<p class="refund">Refunded: ${escape(receipt.refundedFormatted)}</p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Receipt ${escape(receipt.receiptNumber)}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;color:#1f1d3a;max-width:640px;margin:40px auto;padding:0 24px}
h1{font-size:22px;margin:0 0 4px}.muted{color:#6b6987;font-size:13px}
table{width:100%;border-collapse:collapse;margin:24px 0}td{padding:10px 0;border-bottom:1px solid #e6e4f0}
.r{text-align:right}.total td{font-weight:bold;border-bottom:none}.refund{color:#b42318}
@media print{body{margin:0}}
</style></head><body>
<h1>Reclaim Your Health</h1><p class="muted">Receipt ${escape(receipt.receiptNumber)}</p>
<p>Paid ${escape(receipt.paidAt ? new Date(receipt.paidAt).toUTCString() : '')}<br>
Order ${escape(receipt.orderReference)} · Billed to ${escape(receipt.billedTo)}<br>
Paid with ${escape(receipt.paymentMethod)}</p>
${part}
<table>${rows}${credit}<tr class="total"><td>Amount paid</td><td class="r">${escape(receipt.amountFormatted)}</td></tr></table>
${refund}
<p class="muted">Questions about this payment? Message your consultation team.</p>
</body></html>`;
}
