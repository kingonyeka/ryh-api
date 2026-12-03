/**
 * Events consultation publishes. Names end in a version so payloads can evolve.
 *   assessment.submitted   the online half was finished (dashboard, analytics)
 *   assessment.completed   Dr. Dieter finished it after the call: the full profile exists
 *   profile.email_requested  "Email my profile": comms sends the PDF
 *   booking.confirmed      a consultation was paid and booked (comms: confirmation + calendar)
 *   booking.cancelled      a confirmed booking was cancelled or refunded
 *   booking.conflict       paid after the hold ran out and the time was taken: rebook/refund
 *
 * Consumed: commerce.order.confirmed/reinstated/cancelled/refunded, identity.guest.provisioned.
 */
export const ConsultationEvents = {
  assessmentSubmitted: 'consultation.assessment.submitted.v1',
  assessmentCompleted: 'consultation.assessment.completed.v1',
  profileEmailRequested: 'consultation.profile.email_requested.v1',
  bookingConfirmed: 'consultation.booking.confirmed.v1',
  bookingCancelled: 'consultation.booking.cancelled.v1',
  bookingConflict: 'consultation.booking.conflict.v1',
} as const;

export type ConsultationEventType = (typeof ConsultationEvents)[keyof typeof ConsultationEvents];

export const ConsumedEvents = {
  orderConfirmed: 'commerce.order.confirmed.v1',
  orderReinstated: 'commerce.order.reinstated.v1',
  orderCancelled: 'commerce.order.cancelled.v1',
  orderRefunded: 'commerce.order.refunded.v1',
  guestProvisioned: 'identity.guest.provisioned.v1',
} as const;
