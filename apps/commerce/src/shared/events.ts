/**
 * Events commerce publishes. Other services react to them; nobody calls commerce to ask
 * "was this paid?". Names end in a version so payloads can evolve.
 *
 * For the service that sold the item (consultation, video, coaching):
 *   order.confirmed  first payment received → give access / confirm the booking
 *   order.cancelled  never paid (checkout expired or abandoned) or stopped → release holds
 *   order.overdue    (installment.overdue) a later installment is late → may pause access
 *   order.reinstated the late installment was paid → resume access
 *   order.refunded   all money returned → take access away
 * For comms (emails, in-app): payment.succeeded (receipt), payment.failed,
 *   installment.due (reminder), installment.overdue, refund.succeeded.
 */
export const CommerceEvents = {
  orderConfirmed: 'commerce.order.confirmed.v1',
  orderPaid: 'commerce.order.paid.v1',
  orderCancelled: 'commerce.order.cancelled.v1',
  orderReinstated: 'commerce.order.reinstated.v1',
  orderRefunded: 'commerce.order.refunded.v1',
  paymentSucceeded: 'commerce.payment.succeeded.v1',
  paymentFailed: 'commerce.payment.failed.v1',
  installmentDue: 'commerce.installment.due.v1',
  installmentOverdue: 'commerce.installment.overdue.v1',
  refundSucceeded: 'commerce.refund.succeeded.v1',
} as const;

export type CommerceEventType = (typeof CommerceEvents)[keyof typeof CommerceEvents];
