import { and, asc, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { conflict, notFound } from '@ryh/http';
import {
  prices,
  products,
  type CommerceSchema,
  type Currency,
  type Price,
  type Product,
} from '../../db/schema';

export interface PriceInput {
  currency: Currency;
  unitAmount: number;
  maxInstallments: number;
  /** Each payment when paying in `maxInstallments` parts (e.g. 54900 for 3 × $549). */
  installmentAmount?: number | null | undefined;
}

export interface ProductInput {
  slug?: string | undefined;
  kind: Product['kind'];
  refId?: string | undefined;
  name: string;
  description?: string | undefined;
  /** Slugs this product's fee is credited toward (e.g. ['12-week-reset']). */
  creditFor?: string[] | undefined;
  prices: PriceInput[];
}

const productNotFound = () => notFound('Product not found', 'product_not_found');

/** "12-week program" → "12-week-program" */
const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'product';

/** The ways to pay: in full, and (if offered) in installments, e.g. 3 × $549 = $1,647. */
const plansOf = (price: Price) => {
  const plans = [{ installments: 1, amount: price.unitAmount, total: price.unitAmount }];
  if (price.maxInstallments > 1) {
    const amount = price.installmentAmount ?? Math.ceil(price.unitAmount / price.maxInstallments);
    plans.push({
      installments: price.maxInstallments,
      amount,
      total: price.installmentAmount
        ? price.installmentAmount * price.maxInstallments
        : price.unitAmount,
    });
  }
  return plans;
};

const priceView = (price: Price) => ({
  currency: price.currency,
  unitAmount: price.unitAmount,
  maxInstallments: price.maxInstallments,
  installmentAmount: price.installmentAmount,
  plans: plansOf(price),
});

/**
 * What can be bought, and for how much. Products point at the real thing in another service
 * (kind + refId): a consultation type, a premium video, the 12-week program.
 */
export class ProductService {
  constructor(private readonly db: NodePgDatabase<CommerceSchema>) {}

  private async withPrices(rows: Product[], onlyActive: boolean) {
    if (rows.length === 0) return [];
    const priceRows = await this.db
      .select()
      .from(prices)
      .where(
        and(
          inArray(
            prices.productId,
            rows.map((r) => r.id),
          ),
          eq(prices.active, true),
        ),
      );
    return rows
      .map((product) => ({
        id: product.id,
        slug: product.slug,
        kind: product.kind,
        refId: product.refId,
        name: product.name,
        description: product.description,
        creditFor: product.creditFor,
        active: product.active,
        prices: priceRows.filter((p) => p.productId === product.id).map(priceView),
      }))
      .filter((product) => !onlyActive || product.prices.length > 0);
  }

  /** The shop: active products that have a price (optionally in one currency, or of one kind). */
  async catalog(query: {
    currency?: Currency | undefined;
    kind?: Product['kind'] | undefined;
    refId?: string | undefined;
  }) {
    const rows = await this.db
      .select()
      .from(products)
      .where(
        and(
          eq(products.active, true),
          query.kind ? eq(products.kind, query.kind) : undefined,
          query.refId ? eq(products.refId, query.refId) : undefined,
        ),
      )
      .orderBy(asc(products.name));
    const list = await this.withPrices(rows, true);
    return query.currency
      ? list
          .map((p) => ({
            ...p,
            prices: p.prices.filter((price) => price.currency === query.currency),
          }))
          .filter((p) => p.prices.length > 0)
      : list;
  }

  async getPublic(idOrSlug: string) {
    const isId = /^[0-9a-f-]{36}$/i.test(idOrSlug);
    const product = await this.db.query.products.findFirst({
      where: and(
        isId ? eq(products.id, idOrSlug) : eq(products.slug, idOrSlug),
        eq(products.active, true),
      ),
    });
    if (!product) throw productNotFound();
    return (await this.withPrices([product], false))[0]!;
  }

  // ── Admin ──

  async listAll() {
    const rows = await this.db.select().from(products).orderBy(asc(products.name));
    return this.withPrices(rows, false);
  }

  async get(id: string) {
    const product = await this.db.query.products.findFirst({ where: eq(products.id, id) });
    if (!product) throw productNotFound();
    return (await this.withPrices([product], false))[0]!;
  }

  async create(input: ProductInput) {
    const slug = input.slug ?? slugify(input.name);
    const taken = await this.db.query.products.findFirst({ where: eq(products.slug, slug) });
    if (taken) throw conflict('Another product already uses this slug', 'slug_taken');
    const id = await this.db.transaction(async (tx) => {
      const [product] = await tx
        .insert(products)
        .values({
          slug,
          kind: input.kind,
          refId: input.refId ?? null,
          name: input.name,
          description: input.description ?? '',
          creditFor: input.creditFor ?? [],
        })
        .returning();
      if (input.prices.length > 0) {
        await tx.insert(prices).values(input.prices.map((p) => ({ ...p, productId: product!.id })));
      }
      return product!.id;
    });
    return this.get(id);
  }

  async update(
    id: string,
    input: Partial<Pick<Product, 'name' | 'description' | 'active' | 'refId' | 'creditFor'>>,
  ) {
    await this.get(id);
    await this.db.update(products).set(input).where(eq(products.id, id));
    return this.get(id);
  }

  /**
   * Sets the price in one currency. The old price is switched off, not changed, so orders
   * already placed keep theirs. `unitAmount: null` stops selling in that currency.
   */
  async setPrice(id: string, currency: Currency, input: Omit<PriceInput, 'currency'> | null) {
    await this.get(id);
    await this.db.transaction(async (tx) => {
      await tx
        .update(prices)
        .set({ active: false })
        .where(
          and(eq(prices.productId, id), eq(prices.currency, currency), eq(prices.active, true)),
        );
      if (input) await tx.insert(prices).values({ ...input, currency, productId: id });
    });
    return this.get(id);
  }
}
