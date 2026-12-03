/**
 * The rows of Profile & settings → Notifications, shared by identity (which stores each member's
 * choices) and comms (which follows them). Every notification other services send belongs to
 * one of these, or is transactional (codes, links, security alerts), which always goes out.
 */
export const NOTIFICATION_CATEGORIES = [
  'visitReminders',
  'reportsAndResults',
  'planReminders',
  'consultationTeamMessages',
  'courseUpdates',
  'paymentsAndReceipts',
  'newsAndOffers',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Marked "Required" on the screen: email can't be switched off for these. */
export const REQUIRED_CATEGORIES: readonly NotificationCategory[] = [
  'visitReminders',
  'paymentsAndReceipts',
];

/** Visit reminders still come through during quiet hours ("Visit reminders still come through"). */
export const QUIET_HOURS_EXEMPT: readonly NotificationCategory[] = ['visitReminders'];

export type Channel = 'email' | 'sms' | 'inApp';
export interface Channels {
  email: boolean;
  sms: boolean;
  inApp: boolean;
}
export type ChannelMatrix = Record<NotificationCategory, Channels>;

/** What a new member gets ("Reset to default"), matching the design. */
export const DEFAULT_CHANNELS: ChannelMatrix = {
  visitReminders: { email: true, sms: true, inApp: true },
  reportsAndResults: { email: true, sms: false, inApp: true },
  planReminders: { email: false, sms: false, inApp: true },
  consultationTeamMessages: { email: true, sms: true, inApp: true },
  courseUpdates: { email: true, sms: false, inApp: true },
  paymentsAndReceipts: { email: true, sms: false, inApp: true },
  newsAndOffers: { email: false, sms: false, inApp: false },
};

export interface QuietHours {
  enabled: boolean;
  /** "HH:MM" in the member's time zone. */
  start: string;
  end: string;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, start: '21:00', end: '07:00' };
