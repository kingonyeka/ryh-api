import { inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { products, type CommerceSchema } from '../../db/schema';
import type { ProductInput } from './product.service';
import { ProductService } from './product.service';

/**
 * The products in the designs, so the shop isn't empty on a laptop or on staging. USD prices are
 * from the designs; NGN prices are placeholders:
 * change them in the admin app (or PUT /v1/admin/products/:id/prices/:currency).
 */
export const SAMPLE_PRODUCTS: (ProductInput & { slug: string })[] = [
  {
    slug: 'fit-consultation',
    kind: 'consultation',
    refId: 'fit-consultation',
    name: 'Metabolic Reset Fit Consultation',
    description: 'A 30-minute video call to check whether the 12-week Reset fits you.',
    // The fee counts toward the 12-week Reset if they go on to join.
    creditFor: ['12-week-reset'],
    prices: [
      { currency: 'USD', unitAmount: 14900, maxInstallments: 1 },
      { currency: 'NGN', unitAmount: 7_500_000, maxInstallments: 1 },
    ],
  },
  {
    slug: 'strategy-consultation',
    kind: 'consultation',
    refId: 'strategy-consultation',
    name: 'Weight & Metabolic Strategy Consultation',
    description:
      'A 75-minute review of your history, habits and health markers, with a written plan.',
    prices: [
      { currency: 'USD', unitAmount: 39700, maxInstallments: 1 },
      { currency: 'NGN', unitAmount: 20_000_000, maxInstallments: 1 },
    ],
  },
  {
    slug: '12-week-reset',
    kind: 'program',
    refId: '12-week-reset',
    name: '12-Week Metabolic Reset',
    description:
      'Weekly live sessions with Dr. Dieter and a small group, plus the Complete Course.',
    prices: [
      // $1,497 in full, or 3 × $549.
      { currency: 'USD', unitAmount: 149700, maxInstallments: 3, installmentAmount: 54900 },
      {
        currency: 'NGN',
        unitAmount: 75_000_000,
        maxInstallments: 3,
        installmentAmount: 27_500_000,
      },
    ],
  },
  {
    slug: 'complete-course',
    kind: 'other',
    refId: 'complete-course',
    name: 'Complete Course',
    description: 'All 13 modules on video and reading, on your schedule.',
    prices: [
      { currency: 'USD', unitAmount: 29700, maxInstallments: 1 },
      { currency: 'NGN', unitAmount: 15_000_000, maxInstallments: 1 },
    ],
  },
  {
    slug: 'metabolism-masterclass',
    kind: 'video',
    refId: 'metabolism-masterclass',
    name: 'Metabolism Masterclass',
    description: 'One class on why weight settles around the middle, and the first three changes.',
    prices: [
      { currency: 'USD', unitAmount: 9700, maxInstallments: 1 },
      { currency: 'NGN', unitAmount: 5_000_000, maxInstallments: 1 },
    ],
  },
];

/** Adds the sample products that don't exist yet (by slug). Returns how many were added. */
export async function seedSampleProducts(db: NodePgDatabase<CommerceSchema>): Promise<number> {
  const existing = await db
    .select({ slug: products.slug })
    .from(products)
    .where(
      inArray(
        products.slug,
        SAMPLE_PRODUCTS.map((p) => p.slug),
      ),
    );
  const service = new ProductService(db);
  let added = 0;
  for (const product of SAMPLE_PRODUCTS) {
    if (existing.some((row) => row.slug === product.slug)) continue;
    await service.create(product);
    added += 1;
  }
  return added;
}
