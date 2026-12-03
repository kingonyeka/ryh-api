import { z } from 'zod';
import { CURRENCIES } from '../../db/schema';

const country = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/, 'Use a two-letter country code, e.g. NG')
  .transform((v) => v.toUpperCase());

const metadata = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), z.string().max(200))
  .refine((value) => Object.keys(value).length <= 10, { message: 'At most 10 metadata keys' })
  .optional();

export const checkoutSchema = z.object({
  /** Leave out to choose by `country`. */
  currency: z.enum(CURRENCIES).optional(),
  /** Where the buyer is: African countries we serve pay with Paystack, everyone else USD. */
  country: country.optional(),
  /** Use the member's credits (default true). */
  useCredit: z.boolean().default(true),
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        /** From the service that sent the member here, e.g. { bookingId: "…" }. */
        metadata,
      }),
    )
    .min(1, 'Choose at least one item')
    .max(10),
  /** 1 = pay in full; more (e.g. 3) = installments, where the item allows it. */
  installments: z.coerce.number().int().min(1).max(12).default(1),
  /** Guest checkout (no sign-in): who is paying. The account is created after payment. */
  guest: z
    .object({
      fullName: z.string().trim().min(2, 'Enter your full name').max(120),
      email: z
        .email('Enter a valid email')
        .max(254)
        .transform((v) => v.toLowerCase()),
      phone: z
        .string()
        .trim()
        .transform((v) => v.replace(/[\s().-]/g, ''))
        .pipe(
          z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the international format, e.g. +15550142290'),
        ),
    })
    .optional(),
});

/** GET /v1/checkout/quote?productId=…&installments=3&country=NG */
export const quoteSchema = z.object({
  productId: z.uuid(),
  installments: z.coerce.number().int().min(1).max(12).default(1),
  currency: z.enum(CURRENCIES).optional(),
  country: country.optional(),
  useCredit: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export const orderListSchema = z.object({
  status: z
    .enum(['pending_payment', 'active', 'overdue', 'paid', 'cancelled', 'refunded'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const orderParamsSchema = z.object({ id: z.uuid() });
export const installmentParamsSchema = z.object({
  id: z.uuid(),
  number: z.coerce.number().int().min(1).max(12),
});
export const receiptParamsSchema = z.object({ id: z.uuid(), paymentId: z.uuid() });
export const receiptQuerySchema = z.object({ format: z.enum(['json', 'html']).default('json') });
