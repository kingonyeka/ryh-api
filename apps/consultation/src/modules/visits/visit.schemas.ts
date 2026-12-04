import { z } from 'zod';

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const note = z.string().trim().min(2).max(500);

/** "May we transcribe the call for Dr. Dieter's notes?" (asked in the waiting room). */
export const checkInBody = z.object({ transcriptConsent: z.boolean().optional() });

export const rescheduleBody = z.object({ startsAt: instant });

export const cancelBody = z.object({ reason: note.optional() });

export const staffRescheduleBody = z.object({ startsAt: instant, reason: note.optional() });

export const staffCancelBody = z.object({
  reason: note,
  /** Refund the payment in full (needs orders:refund). */
  refund: z.boolean(),
});

export const runningLateBody = z.object({
  minutes: z.coerce.number().int().min(5).max(60),
});

export const dayQuery = z.object({
  /** The clinic day (New York), YYYY-MM-DD. Default: today. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .optional(),
});

export const feedParams = z.object({
  token: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32}\.ics$/, 'Not a calendar link')
    .transform((v) => v.slice(0, -4)),
});

export const roomParams = z.object({ name: z.string().regex(/^[a-z0-9-]{3,80}$/) });
