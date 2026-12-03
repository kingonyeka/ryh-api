import { inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { products, type CommerceSchema } from '../../db/schema';
import type { ProductInput } from './product.service';
import { ProductService } from './product.service';

/**
 * Example products so the shop isn't empty on a laptop or on staging. Prices are placeholders:
 * change them in the admin app (or PUT /v1/admin/products/:id/prices/:currency).
 */
export const SAMPLE_PRODUCTS: (ProductInput & { slug: string })[] = [
  {
    slug: 'initial-consultation',
    kind: 'consultation',
    refId: 'initial-consultation',
    name: 'Initial consultation',
    description: 'A 45-minute video consultation with a clinician.',
    prices: [
      { currency: 'USD', unitAmount: 15000, maxInstallments: 1 },
      { currency: 'NGN', unitAmount: 7_500_000, maxInstallments: 1 },
    ],
  },
  {
    slug: 'gut-health-masterclass',
    kind: 'video',
    refId: 'gut-health-masterclass',
    name: 'Gut health masterclass',
    description: 'A premium video to watch any time.',
    prices: [
      { currency: 'USD', unitAmount: 2900, maxInstallments: 1 },
      { currency: 'NGN', unitAmount: 1_500_000, maxInstallments: 1 },
    ],
  },
  {
    slug: '12-week-program',
    kind: 'program',
    refId: '12-week-program',
    name: '12-week coaching program',
    description: 'Pay in full, or in 3 monthly installments.',
    prices: [
      { currency: 'USD', unitAmount: 60000, maxInstallments: 3 },
      { currency: 'NGN', unitAmount: 45_000_000, maxInstallments: 3 },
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
