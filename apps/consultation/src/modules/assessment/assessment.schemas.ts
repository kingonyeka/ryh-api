import { z } from 'zod';

export const idParams = z.object({ id: z.uuid() });
export const answerParams = z.object({
  id: z.uuid(),
  key: z.string().regex(/^[a-z_]{1,40}$/),
});

/** PUT …/answers/:key { value }. `value: null` = skip ("Skip" or "Prefer not to say"). */
export const answerBody = z.object({ value: z.unknown() }).refine((b) => 'value' in b, {
  message: 'Send { "value": … } (null to skip)',
});

export const startBody = z
  .object({
    /** Start again instead of resuming an unfinished one (members). */
    restart: z.boolean().default(false),
  })
  .default({ restart: false });

export const emailBody = z
  .object({
    /** Guests: where to send it. Members: ignored (their account email is used). */
    email: z.email().max(254).optional(),
    fullName: z.string().trim().min(1).max(120).optional(),
  })
  .default({});

export const adminListQuery = z.object({
  userId: z.uuid().optional(),
  status: z.enum(['draft', 'submitted', 'completed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
