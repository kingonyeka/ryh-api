/**
 * Events consultation publishes. Names end in a version so payloads can evolve.
 *   assessment.submitted   the online half was finished (dashboard, analytics)
 *   assessment.completed   Dr. Dieter finished it after the call: the full profile exists
 *   profile.email_requested  "Email my profile": comms sends the PDF
 *   booking.confirmed      a consultation was paid and booked (comms: confirmation + calendar)
 *   booking.cancelled      a confirmed booking was cancelled or refunded
 *   booking.conflict       paid after the hold ran out and the time was taken: rebook/refund
 *   booking.rescheduled    moved to a new time (comms: updated invite)
 *   visit.reminder         the day before / an hour before (`when`: day | hour)
 *   visit.running_late     "Dr. Dieter is running about N minutes late"
 *   visit.admitted         let in from the waiting room ("Dr. Dieter is ready for you")
 *   visit.completed        the call ended (reports come from this)
 *   visit.no_show          the member never came
 *   visit.missed           the member waited but the call didn't happen (care team rebooks)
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
  bookingRescheduled: 'consultation.booking.rescheduled.v1',
  visitReminder: 'consultation.visit.reminder.v1',
  visitRunningLate: 'consultation.visit.running_late.v1',
  visitAdmitted: 'consultation.visit.admitted.v1',
  visitCompleted: 'consultation.visit.completed.v1',
  visitNoShow: 'consultation.visit.no_show.v1',
  visitMissed: 'consultation.visit.missed.v1',
  /** Dr. Dieter published the report (comms: "Your report is ready", never its contents). */
  reportPublished: 'consultation.report.published.v1',
} as const;

export type ConsultationEventType = (typeof ConsultationEvents)[keyof typeof ConsultationEvents];

export const ConsumedEvents = {
  orderConfirmed: 'commerce.order.confirmed.v1',
  orderReinstated: 'commerce.order.reinstated.v1',
  orderCancelled: 'commerce.order.cancelled.v1',
  orderRefunded: 'commerce.order.refunded.v1',
  guestProvisioned: 'identity.guest.provisioned.v1',
} as const;
