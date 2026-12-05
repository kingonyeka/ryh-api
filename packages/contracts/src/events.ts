/**
 * Every event type on the bus, grouped by the service that owns (publishes) it.
 * Source of truth for docs/architecture/events.md. Adding an event:
 *   1. add it here under its producer,
 *   2. add a payload schema in ./schemas when the event is implemented,
 *   3. document consumers in docs/architecture/events.md.
 * Renaming or removing an event is a breaking change: publish a new version instead.
 */
export const EventTypes = {
  identity: {
    UserRegistered: 'user.registered',
    UserSignedIn: 'user.signed_in',
    RoleChanged: 'role.changed',
    AccessRequested: 'access.requested',
    AccessGranted: 'access.granted',
  },
  clientProfile: {
    ProfileUpdated: 'profile.updated',
    ConsentGranted: 'consent.granted',
    ConsentRevoked: 'consent.revoked',
  },
  assessment: {
    AssessmentCompleted: 'assessment.completed',
    SafetyFlagged: 'safety.flagged',
  },
  catalogue: {
    ProductPublished: 'product.published',
    PriceChanged: 'price.changed',
  },
  orders: {
    OrderPaid: 'order.paid',
    OrderCancelled: 'order.cancelled',
    CreditIssued: 'credit.issued',
    CreditExpired: 'credit.expired',
    RefundRequested: 'refund.requested',
  },
  payments: {
    PaymentSucceeded: 'payment.succeeded',
    PaymentFailed: 'payment.failed',
    InstalmentDue: 'instalment.due',
    RefundSucceeded: 'refund.succeeded',
  },
  scheduling: {
    BookingHeld: 'booking.held',
    BookingConfirmed: 'booking.confirmed',
    BookingRescheduled: 'booking.rescheduled',
    BookingCancelled: 'booking.cancelled',
    DoctorRunningLate: 'doctor.running_late',
  },
  consultation: {
    ConsultationStarted: 'consultation.started',
    ConsultationEnded: 'consultation.ended',
    ReportApproved: 'report.approved',
    RecommendationAdded: 'recommendation.added',
  },
  video: {
    VideoUploaded: 'video.uploaded',
    VideoReady: 'video.ready',
    VideoAccessGranted: 'video.access_granted',
  },
  media: {
    MediaReady: 'media.ready',
    CaptionsDrafted: 'captions.drafted',
  },
  learning: {
    EnrolmentActivated: 'enrolment.activated',
    WeekUnlocked: 'week.unlocked',
    LessonCompleted: 'lesson.completed',
    CourseCompleted: 'course.completed',
    ContentSubmitted: 'content.submitted',
    ContentPublished: 'content.published',
  },
  healthTracking: {
    WeightLogged: 'weight.logged',
    MilestoneReached: 'milestone.reached',
    CheckinCompleted: 'checkin.completed',
    SymptomReported: 'symptom.reported',
  },
  ai: {
    TranscriptReady: 'transcript.ready',
    ReportDrafted: 'report.drafted',
  },
  messaging: {
    MessageSent: 'message.sent',
    MessageOverdue: 'message.overdue',
  },
  notifications: {
    NotificationSent: 'notification.sent',
    NotificationFailed: 'notification.failed',
  },
  files: {
    FileUploaded: 'file.uploaded',
    FileScanned: 'file.scanned',
  },
  reviews: {
    ReviewSubmitted: 'review.submitted',
    FeedbackNegative: 'feedback.negative',
  },
  analytics: {
    ConversionSent: 'conversion.sent',
  },
} as const;

type Values<T> = T[keyof T];
export type EventType = Values<{ [K in keyof typeof EventTypes]: Values<(typeof EventTypes)[K]> }>;

export const ALL_EVENT_TYPES: readonly EventType[] = Object.values(EventTypes).flatMap(
  (group) => Object.values(group) as EventType[],
);
