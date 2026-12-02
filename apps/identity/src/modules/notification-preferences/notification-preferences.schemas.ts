import { z } from 'zod';

/** The rows of the Notifications tab, in screen order. */
export const NOTIFICATION_CATEGORIES = [
  'visitReminders',
  'reportsAndResults',
  'planReminders',
  'careTeamMessages',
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

export const channelsSchema = z
  .object({ email: z.boolean(), sms: z.boolean(), inApp: z.boolean() })
  .strict();
export type Channels = z.infer<typeof channelsSchema>;
export type ChannelMatrix = Record<NotificationCategory, Channels>;

/** What a new member gets ("Reset to default"), matching the design. */
export const DEFAULT_CHANNELS: ChannelMatrix = {
  visitReminders: { email: true, sms: true, inApp: true },
  reportsAndResults: { email: true, sms: false, inApp: true },
  planReminders: { email: false, sms: false, inApp: true },
  careTeamMessages: { email: true, sms: true, inApp: true },
  courseUpdates: { email: true, sms: false, inApp: true },
  paymentsAndReceipts: { email: true, sms: false, inApp: true },
  newsAndOffers: { email: false, sms: false, inApp: false },
};

export const DEFAULT_QUIET_HOURS = { enabled: true, start: '21:00', end: '07:00' };

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time, e.g. 21:00');

/**
 * PUT /v1/account/notification-preferences ("Save preferences"). Send only the rows that
 * changed, or all of them; anything left out keeps its current setting.
 */
export const updatePreferencesSchema = z
  .object({
    channels: z
      .object(
        Object.fromEntries(
          NOTIFICATION_CATEGORIES.map((category) => [category, channelsSchema.optional()]),
        ) as Record<NotificationCategory, z.ZodOptional<typeof channelsSchema>>,
      )
      .strict()
      .optional(),
    quietHours: z
      .object({ enabled: z.boolean(), start: time.optional(), end: time.optional() })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    for (const category of REQUIRED_CATEGORIES) {
      if (input.channels?.[category]?.email === false) {
        ctx.addIssue({
          code: 'custom',
          path: ['channels', category, 'email'],
          message: 'Email is required for this notification',
        });
      }
    }
  });
export type UpdatePreferencesInput = z.infer<typeof updatePreferencesSchema>;
