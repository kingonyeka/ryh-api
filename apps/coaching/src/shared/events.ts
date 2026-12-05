/**
 * The event contract with other services. Names end in a version so payloads can evolve.
 *
 * Consumed (queue `coaching.events`):
 *   commerce.order.confirmed.v1   first payment in → the member's place (line kind "program",
 *                                 metadata.coachingHoldId or metadata.cohortId)
 *   commerce.order.reinstated.v1  a late installment was paid → active again
 *   commerce.installment.overdue.v1 an installment is 3 days late → paused
 *   commerce.order.cancelled.v1   never paid → the held place is released
 *   commerce.order.refunded.v1    refunded → the place is given up
 *   identity.guest.provisioned.v1 a guest's new account → their place moves to it
 *   video.completed.v1            a lesson watched to the end → this week's to-do
 *   video.replay.ready.v1         a class recording is on Vimeo → "Watch replay"
 *   video.replay.failed.v1        it couldn't be processed
 *
 * Published (outbox):
 *   coaching.enrolment.confirmed.v1  → comms: "You're in" (what happens next)
 *   coaching.enrolment.paused.v1 / .resumed.v1 / .cancelled.v1 → comms (in-app)
 *   coaching.class.reminder.v1       { when: day | hour } → comms, one per member
 *   coaching.class.rescheduled.v1    → comms, one per member
 *   coaching.class.cancelled.v1      → comms, one per member
 *   coaching.replay.recorded.v1      { sessionId, title, downloadUrl } → video (imports to Vimeo)
 *   coaching.assignment.reviewed.v1  → comms: "Dr. Dieter left feedback"
 *   coaching.waitlist.opened.v1      → comms: sign-ups are open (48 hours before others)
 */
export const ConsumedEvents = {
  orderConfirmed: 'commerce.order.confirmed.v1',
  orderReinstated: 'commerce.order.reinstated.v1',
  installmentOverdue: 'commerce.installment.overdue.v1',
  orderCancelled: 'commerce.order.cancelled.v1',
  orderRefunded: 'commerce.order.refunded.v1',
  guestProvisioned: 'identity.guest.provisioned.v1',
  videoCompleted: 'video.completed.v1',
  replayReady: 'video.replay.ready.v1',
  replayFailed: 'video.replay.failed.v1',
} as const;

export const CoachingEvents = {
  enrolmentConfirmed: 'coaching.enrolment.confirmed.v1',
  enrolmentPaused: 'coaching.enrolment.paused.v1',
  enrolmentResumed: 'coaching.enrolment.resumed.v1',
  enrolmentCancelled: 'coaching.enrolment.cancelled.v1',
  classReminder: 'coaching.class.reminder.v1',
  classRescheduled: 'coaching.class.rescheduled.v1',
  classCancelled: 'coaching.class.cancelled.v1',
  replayRecorded: 'coaching.replay.recorded.v1',
  assignmentReviewed: 'coaching.assignment.reviewed.v1',
  waitlistOpened: 'coaching.waitlist.opened.v1',
} as const;

export type CoachingEventType = (typeof CoachingEvents)[keyof typeof CoachingEvents];
