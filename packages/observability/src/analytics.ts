/**
 * Product analytics (PostHog), from the backend: the moments that matter for the business,
 * taken from the events services already publish. The frontend adds page views and clicks.
 *
 * Privacy: each event lists the exact properties it may send. Names, emails, phone numbers,
 * addresses, assessment answers, scores and report contents are never sent. People are known
 * only by their account ID.
 */

/** The published event, as far as analytics needs it (structurally an EventEnvelope). */
export interface PublishedEvent {
  id: string;
  type: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

interface AnalyticsRule {
  /** PostHog event name. */
  name: string;
  /** Payload fields copied as they are (strings, numbers and booleans only). */
  properties?: readonly string[];
  /** Extra properties worked out from the payload. */
  derive?: (payload: Record<string, unknown>) => Record<string, string | number | boolean>;
  /** For events without an account (guests): which ID groups them. */
  anonymousKey?: string;
}

const ORDER = ['orderId', 'currency', 'country', 'total', 'paymentPlan', 'installmentCount'];
const BOOKING = ['bookingId', 'visitType', 'minutes', 'guest'];

/** What was bought, without names: e.g. "consultation:fit-consultation,video". */
function orderProducts(payload: Record<string, unknown>) {
  const lines = Array.isArray(payload.lines) ? (payload.lines as Record<string, unknown>[]) : [];
  const kinds = [
    ...new Set(lines.map((line) => (typeof line.kind === 'string' ? line.kind : 'unknown'))),
  ].sort();
  return { products: kinds.join(','), lineCount: lines.length };
}

export const ANALYTICS_RULES: Readonly<Record<string, AnalyticsRule>> = {
  'identity.user.registered.v1': { name: 'user_signed_up' },
  'identity.guest.provisioned.v1': { name: 'guest_account_created' },

  'commerce.order.confirmed.v1': {
    name: 'order_confirmed',
    properties: ORDER,
    derive: orderProducts,
    anonymousKey: 'orderId',
  },
  'commerce.order.paid.v1': {
    name: 'order_paid_in_full',
    properties: ORDER,
    derive: orderProducts,
    anonymousKey: 'orderId',
  },
  'commerce.order.refunded.v1': {
    name: 'order_refunded',
    properties: ORDER,
    derive: orderProducts,
    anonymousKey: 'orderId',
  },
  'commerce.payment.failed.v1': {
    name: 'payment_failed',
    properties: ['orderId', 'currency', 'country', 'paymentPlan'],
    anonymousKey: 'orderId',
  },

  // No scores, levels or recommendations: they describe a person's health.
  'consultation.assessment.submitted.v1': {
    name: 'assessment_submitted',
    properties: ['assessmentId'],
    anonymousKey: 'assessmentId',
  },
  'consultation.assessment.completed.v1': {
    name: 'assessment_completed',
    properties: ['assessmentId'],
  },
  'consultation.booking.confirmed.v1': {
    name: 'consultation_booked',
    properties: [...BOOKING, 'currency'],
    anonymousKey: 'bookingId',
  },
  'consultation.booking.rescheduled.v1': {
    name: 'consultation_rescheduled',
    properties: [...BOOKING, 'rescheduledBy'],
  },
  'consultation.booking.cancelled.v1': {
    name: 'consultation_cancelled',
    properties: [...BOOKING, 'reason', 'cancelledBy', 'refund'],
    anonymousKey: 'bookingId',
  },
  'consultation.visit.completed.v1': { name: 'consultation_attended', properties: BOOKING },
  'consultation.visit.no_show.v1': { name: 'consultation_no_show', properties: BOOKING },
  'consultation.visit.missed.v1': { name: 'consultation_missed', properties: BOOKING },
  'consultation.report.published.v1': { name: 'report_published', properties: ['reportId'] },

  'video.access.granted.v1': {
    name: 'video_unlocked',
    properties: ['videoId', 'slug', 'source'],
  },
  'video.completed.v1': { name: 'video_completed', properties: ['videoId', 'slug'] },

  'coaching.enrolment.confirmed.v1': {
    name: 'coaching_enrolled',
    properties: ['enrolmentId', 'cohortId', 'cohortName'],
    anonymousKey: 'enrolmentId',
  },
  'coaching.enrolment.paused.v1': {
    name: 'coaching_paused',
    properties: ['enrolmentId', 'cohortId'],
  },
  'coaching.enrolment.resumed.v1': {
    name: 'coaching_resumed',
    properties: ['enrolmentId', 'cohortId'],
  },
  'coaching.enrolment.cancelled.v1': {
    name: 'coaching_left',
    properties: ['enrolmentId', 'cohortId', 'status'],
  },
  'coaching.assignment.reviewed.v1': { name: 'coaching_assignment_reviewed', properties: ['week'] },
};

export interface AnalyticsEvent {
  distinctId: string;
  event: string;
  properties: Record<string, string | number | boolean>;
  timestamp: Date;
  /** The event ID, so PostHog ignores a repeat if the outbox sends an event twice. */
  uuid: string;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** Turns a published event into a PostHog event, or null for events we don't track. */
export function toAnalyticsEvent(event: PublishedEvent, service: string): AnalyticsEvent | null {
  const rule = ANALYTICS_RULES[event.type];
  if (!rule) return null;
  const { payload } = event;

  const properties: AnalyticsEvent['properties'] = { service };
  for (const key of rule.properties ?? []) {
    const value = payload[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      properties[key] = value;
    }
  }
  Object.assign(properties, rule.derive?.(payload));

  const userId = typeof payload.userId === 'string' ? payload.userId : undefined;
  let distinctId = userId;
  if (!distinctId) {
    const key = rule.anonymousKey ? payload[rule.anonymousKey] : undefined;
    if (typeof key !== 'string') return null;
    // A guest: counted, but no person profile is made from it.
    distinctId = `guest:${key}`;
    properties.$process_person_profile = false;
  }

  return {
    distinctId,
    event: rule.name,
    properties,
    timestamp: new Date(event.occurredAt),
    uuid: UUID.test(event.id) ? event.id : '',
  };
}

export interface AnalyticsClient {
  capture(message: {
    distinctId: string;
    event: string;
    properties: Record<string, unknown>;
    timestamp: Date;
    uuid?: string;
  }): void;
  shutdown(timeoutMs?: number): Promise<void>;
}

export interface ProductAnalytics {
  /** Pass to OutboxRelay as onEvent. Never throws. */
  track(this: void, event: PublishedEvent): void;
  shutdown(): Promise<void>;
}

export const noAnalytics: ProductAnalytics = {
  track: () => undefined,
  shutdown: () => Promise.resolve(),
};

export function createProductAnalytics(client: AnalyticsClient, service: string): ProductAnalytics {
  return {
    track(event) {
      try {
        const message = toAnalyticsEvent(event, service);
        if (!message) return;
        const { uuid, ...rest } = message;
        client.capture(uuid ? { ...rest, uuid } : rest);
      } catch {
        // Analytics must never get in the way of publishing events.
      }
    },
    shutdown: () => client.shutdown(2000),
  };
}
