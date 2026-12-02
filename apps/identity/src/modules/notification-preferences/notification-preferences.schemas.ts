import { z } from 'zod';
import {
  NOTIFICATION_CATEGORIES,
  REQUIRED_CATEGORIES,
  type NotificationCategory,
} from '@ryh/events';

// The categories, defaults and "Required" rows are shared with comms (@ryh/events).
export {
  DEFAULT_CHANNELS,
  DEFAULT_QUIET_HOURS,
  NOTIFICATION_CATEGORIES,
  REQUIRED_CATEGORIES,
  type ChannelMatrix,
  type Channels,
  type NotificationCategory,
} from '@ryh/events';

export const channelsSchema = z
  .object({ email: z.boolean(), sms: z.boolean(), inApp: z.boolean() })
  .strict();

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
