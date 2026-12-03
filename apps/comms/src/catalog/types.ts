import type { NotificationCategory } from '@ryh/events';
import type { Contact } from '../db/schema';

/** Who receives a notification. Missing email or phone means that channel is skipped. */
export interface Recipient {
  userId?: string | undefined;
  fullName: string;
  email?: string | null | undefined;
  phone?: string | null | undefined;
}

/** What a notification says on each channel. Leave a channel out to not use it. */
export interface Rendered {
  email?: {
    subject: string;
    html: string;
    text: string;
    /** Files to attach (e.g. a PDF). Removed from the database once the email is sent. */
    attachments?: { filename: string; contentType: string; contentBase64: string }[];
  };
  sms?: string;
  inApp?: { title: string; body: string; link?: string };
}

export interface RenderContext {
  /** The client web app, for links (e.g. `${appUrl}/settings/security`). */
  appUrl: string;
}

/**
 * One kind of notification. To add one when a new service is built:
 *   1. the service publishes an event (outbox), e.g. consultation.booking.confirmed.v1;
 *   2. add a definition here: which event, which category, who gets it, and what it says;
 *   3. register it in catalog/index.ts.
 */
export interface NotificationDefinition<TPayload = Record<string, unknown>> {
  /** Stable name, used in logs and the deliveries table, e.g. "consultation.booking_confirmed". */
  key: string;
  eventType: string;
  /**
   * The Notifications-tab row it belongs to, which decides channels and quiet hours.
   * null = account and security messages (codes, links, alerts): always sent, never delayed.
   */
  category: NotificationCategory | null;
  /** Who gets it. `contact` is comms' copy of the member's details, when the event has a userId. */
  recipient(payload: TPayload, contact: Contact | undefined): Recipient | undefined;
  render(payload: TPayload, recipient: Recipient, context: RenderContext): Rendered;
}

/** Lets definitions keep their payload type while living in one list. */
export const defineNotification = <TPayload>(definition: NotificationDefinition<TPayload>) =>
  definition as unknown as NotificationDefinition;
