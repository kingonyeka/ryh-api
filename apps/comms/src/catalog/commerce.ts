import { defineNotification, type Recipient } from './types';
import type { Contact } from '../db/schema';
import { firstName, renderEmail } from './templates/layout';

/**
 * Notifications for commerce's events: receipts, failed payments, installment reminders and
 * refunds. All are in the "Payments & receipts" row of the Notifications tab (email can't be
 * switched off there: it's Required).
 */

interface OrderPayload {
  orderId: string;
  reference: string;
  userId: string;
  email?: string;
  currency: 'USD' | 'NGN';
  total: number;
  installmentCount: number;
  lines: { name: string }[];
}

interface PaymentPayload extends OrderPayload {
  amount: number;
  receiptNumber?: string;
  installmentNumber?: number;
  nextDueAt?: string | null;
  dueAt?: string | null;
  reason?: string;
  paymentId?: string;
  fullyRefunded?: boolean;
}

/** 123456 USD → "$1,234.56"; 500000 NGN → "₦5,000.00" (amounts are in cents/kobo). */
export function formatMoney(amount: number, currency: 'USD' | 'NGN'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).format(amount / 100);
}

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(
    new Date(iso),
  );

const whatFor = (p: OrderPayload) =>
  p.lines.length === 1 ? p.lines[0]!.name : `${p.lines[0]?.name ?? 'Your order'} and more`;

/** The member, from comms' contacts (or the email on the order, if comms has no copy yet). */
const member = (p: OrderPayload, contact: Contact | undefined): Recipient => ({
  userId: p.userId,
  fullName: contact?.fullName ?? '',
  email: contact?.email ?? p.email,
});

const part = (p: PaymentPayload) =>
  p.installmentCount > 1 && p.installmentNumber
    ? ` (installment ${p.installmentNumber} of ${p.installmentCount})`
    : '';

export const paymentReceipt = defineNotification<PaymentPayload>({
  key: 'commerce.payment_receipt',
  eventType: 'commerce.payment.succeeded.v1',
  category: 'paymentsAndReceipts',
  recipient: member,
  render: (p, r, { appUrl }) => {
    const amount = formatMoney(p.amount, p.currency);
    const next = p.nextDueAt
      ? `Your next installment is due on ${formatDate(p.nextDueAt)}. We'll remind you a few days before.`
      : undefined;
    return {
      email: {
        subject: `Receipt ${p.receiptNumber ?? ''} · ${amount}`.trim(),
        ...renderEmail({
          preheader: `We received ${amount}. Thank you.`,
          heading: 'Payment received',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, thank you. We received ${amount} for ${whatFor(p)}${part(p)}.`,
            `Receipt ${p.receiptNumber ?? ''} · Order ${p.reference}`,
            ...(next ? [next] : []),
          ],
          button: { label: 'View receipt', url: `${appUrl}/orders/${p.orderId}` },
        }),
      },
      inApp: {
        title: 'Payment received',
        body: `${amount} for ${whatFor(p)}${part(p)}.`,
        link: `/orders/${p.orderId}`,
      },
    };
  },
});

export const paymentFailed = defineNotification<PaymentPayload>({
  key: 'commerce.payment_failed',
  eventType: 'commerce.payment.failed.v1',
  category: 'paymentsAndReceipts',
  recipient: member,
  render: (p, r, { appUrl }) => ({
    email: {
      subject: "Your payment didn't go through",
      ...renderEmail({
        preheader: 'Nothing was charged. You can try again.',
        heading: "Your payment didn't go through",
        paragraphs: [
          `Hi ${firstName(r.fullName)}, your payment of ${formatMoney(p.amount, p.currency)} for ${whatFor(p)} didn't go through, so nothing was charged.`,
          'You can try again with the same card or another one.',
        ],
        button: { label: 'Try again', url: `${appUrl}/orders/${p.orderId}` },
      }),
    },
    inApp: {
      title: "Payment didn't go through",
      body: `Nothing was charged for ${whatFor(p)}. Try again when you're ready.`,
      link: `/orders/${p.orderId}`,
    },
  }),
});

export const installmentDue = defineNotification<PaymentPayload>({
  key: 'commerce.installment_due',
  eventType: 'commerce.installment.due.v1',
  category: 'paymentsAndReceipts',
  recipient: member,
  render: (p, r, { appUrl }) => {
    const amount = formatMoney(p.amount, p.currency);
    const when = p.dueAt ? formatDate(p.dueAt) : 'soon';
    return {
      email: {
        subject: `Installment ${p.installmentNumber} of ${p.installmentCount} is due ${when}`,
        ...renderEmail({
          preheader: `${amount} for ${whatFor(p)}.`,
          heading: 'Your next installment is coming up',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, installment ${p.installmentNumber} of ${p.installmentCount} for ${whatFor(p)} (${amount}) is due on ${when}.`,
          ],
          button: { label: 'Pay now', url: `${appUrl}/orders/${p.orderId}` },
        }),
      },
      inApp: {
        title: `Installment due ${when}`,
        body: `${amount} for ${whatFor(p)}.`,
        link: `/orders/${p.orderId}`,
      },
    };
  },
});

export const installmentOverdue = defineNotification<PaymentPayload>({
  key: 'commerce.installment_overdue',
  eventType: 'commerce.installment.overdue.v1',
  category: 'paymentsAndReceipts',
  recipient: member,
  render: (p, r, { appUrl }) => {
    const amount = formatMoney(p.amount, p.currency);
    return {
      email: {
        subject: 'Your installment is overdue',
        ...renderEmail({
          preheader: `${amount} for ${whatFor(p)} is overdue.`,
          heading: 'Your installment is overdue',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, installment ${p.installmentNumber} of ${p.installmentCount} for ${whatFor(p)} (${amount}) hasn't been paid yet.`,
            'Pay it now to keep your access. If something is wrong, message your consultation team.',
          ],
          button: { label: 'Pay now', url: `${appUrl}/orders/${p.orderId}` },
        }),
      },
      inApp: {
        title: 'Installment overdue',
        body: `${amount} for ${whatFor(p)}. Pay now to keep your access.`,
        link: `/orders/${p.orderId}`,
      },
    };
  },
});

export const refundIssued = defineNotification<PaymentPayload>({
  key: 'commerce.refund_issued',
  eventType: 'commerce.refund.succeeded.v1',
  category: 'paymentsAndReceipts',
  recipient: member,
  render: (p, r, { appUrl }) => {
    const amount = formatMoney(p.amount, p.currency);
    return {
      email: {
        subject: `Refund of ${amount} issued`,
        ...renderEmail({
          preheader: 'It can take 5–10 business days to reach your account.',
          heading: 'Your refund is on its way',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, we've refunded ${amount} for ${whatFor(p)} (order ${p.reference}).`,
            'It can take 5–10 business days to show on your statement, depending on your bank.',
          ],
          button: { label: 'View order', url: `${appUrl}/orders/${p.orderId}` },
        }),
      },
      inApp: {
        title: 'Refund issued',
        body: `${amount} for ${whatFor(p)}.`,
        link: `/orders/${p.orderId}`,
      },
    };
  },
});

export const commerceNotifications = [
  paymentReceipt,
  paymentFailed,
  installmentDue,
  installmentOverdue,
  refundIssued,
];
