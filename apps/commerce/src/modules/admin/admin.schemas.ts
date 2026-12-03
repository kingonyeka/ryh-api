import { z } from 'zod';

const amount = z.coerce.number().int().positive().max(1_000_000_000);

export const adminOrderListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z
    .enum(['pending_payment', 'active', 'overdue', 'paid', 'cancelled', 'refunded'])
    .optional(),
  userId: z.uuid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const refundSchema = z.object({
  paymentId: z.uuid(),
  /** Smallest unit (cents/kobo). Leave out for everything that's left on the payment. */
  amount: amount.optional(),
  reason: z.string().trim().min(3, 'Say why').max(500),
});

export const cancelSchema = z.object({ reason: z.string().trim().min(3, 'Say why').max(500) });

const priceInput = z.object({
  unitAmount: amount,
  maxInstallments: z.coerce.number().int().min(1).max(12).default(1),
});

export const createProductSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and dashes')
    .max(60)
    .optional(),
  kind: z.enum(['consultation', 'video', 'program', 'other']),
  refId: z.string().trim().min(1).max(100).optional(),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).optional(),
  prices: z
    .array(priceInput.extend({ currency: z.enum(['USD', 'NGN']) }))
    .max(2)
    .default([]),
});

export const updateProductSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    active: z.boolean().optional(),
    refId: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'Nothing to change',
  });

export const setPriceSchema = priceInput;

export const priceParamsSchema = z.object({ id: z.uuid(), currency: z.enum(['USD', 'NGN']) });
