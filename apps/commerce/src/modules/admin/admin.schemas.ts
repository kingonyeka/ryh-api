import { z } from 'zod';
import { CURRENCIES } from '../../db/schema';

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

const currencies = z.enum(CURRENCIES);
const slugList = z
  .array(
    z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use product slugs'),
  )
  .max(20);

const priceFields = z.object({
  unitAmount: amount,
  maxInstallments: z.coerce.number().int().min(1).max(12).default(1),
  /** Each installment, if not the price split evenly (e.g. 54900 for 3 × $549). */
  installmentAmount: amount.nullable().optional(),
});
const installmentRule = {
  check: (p: { installmentAmount?: number | null | undefined; maxInstallments: number }) =>
    !p.installmentAmount || p.maxInstallments > 1,
  message: {
    message: 'installmentAmount needs maxInstallments of 2 or more',
    path: ['installmentAmount'],
  },
};
const priceInput = priceFields.refine(installmentRule.check, installmentRule.message);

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
  creditFor: slugList.optional(),
  prices: z
    .array(
      priceFields
        .extend({ currency: currencies })
        .refine(installmentRule.check, installmentRule.message),
    )
    .max(CURRENCIES.length)
    .default([]),
});

export const updateProductSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    active: z.boolean().optional(),
    refId: z.string().trim().min(1).max(100).nullable().optional(),
    creditFor: slugList.optional(),
  })
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: 'Nothing to change',
  });

export const setPriceSchema = priceInput;

export const priceParamsSchema = z.object({ id: z.uuid(), currency: currencies });

export const grantCreditSchema = z.object({
  userId: z.uuid(),
  currency: currencies.default('USD'),
  amount,
  appliesTo: slugList.min(1, 'Say what it can be used for'),
  reason: z.string().trim().min(3, 'Say why').max(200),
  validDays: z.coerce.number().int().min(1).max(3650).optional(),
});

export const creditListSchema = z.object({ userId: z.uuid() });
