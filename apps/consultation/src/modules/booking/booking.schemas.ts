import { z } from 'zod';
import { isTimeZone } from '../../shared/time';
import { VISIT_TYPE_KEYS } from './visit-types';

const timeZone = z.string().trim().refine(isTimeZone, 'Not a time zone, e.g. America/New_York');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const availabilityQuery = z.object({
  visitType: z.enum(VISIT_TYPE_KEYS),
  /** The first day to show, in `timeZone`. Default: today. */
  from: isoDate.optional(),
  days: z.coerce.number().int().min(1).max(14).default(7),
  timeZone: timeZone.default('America/New_York'),
});

export const holdBody = z.object({
  visitType: z.enum(VISIT_TYPE_KEYS),
  startsAt: instant,
  timeZone,
  /** The assessment this booking follows (Dr. Dieter reads it first). Optional. */
  assessmentId: z.uuid().optional(),
});

export const changeTimeBody = z.object({ startsAt: instant });

export const detailsBody = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name').max(120),
  email: z.email('Enter a valid email').max(254),
  phone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s().-]/g, ''))
    .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the international format, e.g. +15550142290')),
  timeZone: timeZone.optional(),
});

export const idParams = z.object({ id: z.uuid() });

export const adminBookingsQuery = z.object({
  status: z.enum(['held', 'confirmed', 'expired', 'cancelled', 'conflict']).optional(),
  from: instant.optional(),
  to: instant.optional(),
  userId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use HH:MM')
  .transform((v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3)));

export const scheduleBody = z.object({
  timeZone: timeZone.optional(),
  weekly: z
    .array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        blocks: z
          .array(z.object({ start: hhmm, end: hhmm }))
          .max(6)
          .refine(
            (blocks) => blocks.every((b) => b.end > b.start),
            'Each block must end after it starts',
          )
          .refine(
            (blocks) =>
              [...blocks]
                .sort((a, b) => a.start - b.start)
                .every((b, i, list) => i === 0 || b.start >= list[i - 1]!.end),
            'Blocks on a day must not overlap',
          ),
      }),
    )
    .max(7)
    .refine(
      (days) => new Set(days.map((d) => d.weekday)).size === days.length,
      'Each weekday once',
    ),
});

export const timeOffBody = z.object({
  startsAt: instant,
  endsAt: instant,
  reason: z.string().trim().max(200).default(''),
});
