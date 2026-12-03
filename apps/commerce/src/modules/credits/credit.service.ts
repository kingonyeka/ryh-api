import { and, arrayOverlaps, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { notFound } from '@ryh/http';
import {
  creditRedemptions,
  credits,
  orderLines,
  products,
  type CommerceSchema,
  type Credit,
  type Currency,
  type Order,
} from '../../db/schema';
import { addDays } from '../../shared/money';
import type { Db } from '../../shared/outbox';

export interface CreditSettings {
  validDays: number;
}

const creditView = (credit: Credit, names: Record<string, string>) => ({
  id: credit.id,
  currency: credit.currency,
  amount: credit.amount,
  remaining: credit.remaining,
  appliesTo: credit.appliesTo.map((slug) => ({ slug, name: names[slug] ?? slug })),
  reason: credit.reason,
  status: credit.status,
  expiresAt: credit.expiresAt,
  createdAt: credit.createdAt,
});

/**
 * Credits: money a member can put toward certain products. The Fit Consultation's fee becomes a
 * credit toward the 12-week Reset when it's paid; staff can also give one. At checkout a credit is
 * reserved (taken off `remaining`), applied when the order is paid, and released if it isn't.
 */
export class CreditService {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly settings: CreditSettings,
  ) {}

  private usable(userId: string, currency: Currency, slugs: string[]) {
    return and(
      eq(credits.userId, userId),
      eq(credits.currency, currency),
      eq(credits.status, 'active'),
      gt(credits.remaining, 0),
      gt(credits.expiresAt, new Date()),
      arrayOverlaps(credits.appliesTo, slugs),
    );
  }

  /** How much credit a member could use on these products (for the price shown before paying). */
  async available(db: Db, userId: string, currency: Currency, slugs: string[]) {
    if (slugs.length === 0) return 0;
    const [row] = await db
      .select({ total: sql<string>`coalesce(sum(${credits.remaining}), 0)` })
      .from(credits)
      .where(this.usable(userId, currency, slugs));
    return Number(row?.total ?? 0);
  }

  /** Takes up to `max` from the member's credits (soonest to expire first) for this order. */
  async reserve(
    tx: Db,
    userId: string,
    currency: Currency,
    slugs: string[],
    max: number,
    orderId: string,
  ) {
    if (max <= 0 || slugs.length === 0) return 0;
    const rows = await tx
      .select()
      .from(credits)
      .where(this.usable(userId, currency, slugs))
      .orderBy(asc(credits.expiresAt))
      .for('update');
    let taken = 0;
    for (const credit of rows) {
      const amount = Math.min(credit.remaining, max - taken);
      if (amount <= 0) break;
      await tx
        .update(credits)
        .set({
          remaining: credit.remaining - amount,
          status: credit.remaining - amount === 0 ? 'used' : 'active',
        })
        .where(eq(credits.id, credit.id));
      await tx.insert(creditRedemptions).values({ creditId: credit.id, orderId, amount });
      taken += amount;
    }
    return taken;
  }

  /** The order was paid: its reserved credits are spent for good. */
  async applyFor(tx: Db, orderId: string) {
    await tx
      .update(creditRedemptions)
      .set({ status: 'applied' })
      .where(and(eq(creditRedemptions.orderId, orderId), eq(creditRedemptions.status, 'reserved')));
  }

  /** The order was cancelled or refunded: its credits go back (if they haven't expired). */
  async releaseFor(tx: Db, orderId: string) {
    const rows = await tx
      .update(creditRedemptions)
      .set({ status: 'released' })
      .where(
        and(
          eq(creditRedemptions.orderId, orderId),
          inArray(creditRedemptions.status, ['reserved', 'applied']),
        ),
      )
      .returning();
    for (const row of rows) {
      await tx
        .update(credits)
        .set({
          remaining: sql`${credits.remaining} + ${row.amount}`,
          status: sql`case when ${credits.status} = 'used' then 'active'::credit_status else ${credits.status} end`,
        })
        .where(eq(credits.id, row.creditId));
    }
    return rows.reduce((sum, row) => sum + row.amount, 0);
  }

  /**
   * Grants the credits an order earns (once per line). Called when the first payment arrives, or
   * when a guest's order gets its account. Nothing for guests without one yet.
   */
  async grantFromOrder(tx: Db, order: Order) {
    if (!order.userId || !order.confirmedAt) return 0;
    const lines = await tx
      .select({ line: orderLines, creditFor: products.creditFor })
      .from(orderLines)
      .innerJoin(products, eq(products.id, orderLines.productId))
      .where(eq(orderLines.orderId, order.id));
    let granted = 0;
    for (const { line, creditFor } of lines) {
      if (creditFor.length === 0 || line.total <= 0) continue;
      const inserted = await tx
        .insert(credits)
        .values({
          userId: order.userId,
          currency: order.currency,
          amount: line.total,
          remaining: line.total,
          appliesTo: creditFor,
          sourceOrderId: order.id,
          sourceLineId: line.id,
          reason: `${line.name} fee`,
          expiresAt: addDays(order.confirmedAt, this.settings.validDays),
        })
        .onConflictDoNothing()
        .returning({ id: credits.id });
      granted += inserted.length;
    }
    return granted;
  }

  /** The order that earned a credit was refunded: what's left of it is taken back. */
  async revokeFromOrder(tx: Db, orderId: string) {
    await tx
      .update(credits)
      .set({ status: 'revoked', remaining: 0 })
      .where(and(eq(credits.sourceOrderId, orderId), eq(credits.status, 'active')));
  }

  /** Background job: credits past their date. */
  async expireOld() {
    const rows = await this.db
      .update(credits)
      .set({ status: 'expired' })
      .where(and(eq(credits.status, 'active'), lt(credits.expiresAt, new Date())))
      .returning({ id: credits.id });
    return rows.length;
  }

  private async names(list: Credit[]) {
    const slugs = [...new Set(list.flatMap((c) => c.appliesTo))];
    if (slugs.length === 0) return {};
    const rows = await this.db
      .select({ slug: products.slug, name: products.name })
      .from(products)
      .where(inArray(products.slug, slugs));
    return Object.fromEntries(rows.map((r) => [r.slug, r.name]));
  }

  /** "Your credits": usable ones first. */
  async listForUser(userId: string, includeAll = false) {
    const rows = await this.db
      .select()
      .from(credits)
      .where(
        and(
          eq(credits.userId, userId),
          includeAll ? undefined : eq(credits.status, 'active'),
          includeAll ? undefined : gt(credits.expiresAt, new Date()),
        ),
      )
      .orderBy(asc(credits.expiresAt), desc(credits.createdAt));
    const names = await this.names(rows);
    return rows.map((row) => creditView(row, names));
  }

  /** Staff goodwill. */
  async grant(input: {
    userId: string;
    currency: Currency;
    amount: number;
    appliesTo: string[];
    reason: string;
    validDays?: number | undefined;
    grantedById: string;
  }) {
    const [row] = await this.db
      .insert(credits)
      .values({
        userId: input.userId,
        currency: input.currency,
        amount: input.amount,
        remaining: input.amount,
        appliesTo: input.appliesTo,
        reason: input.reason,
        grantedById: input.grantedById,
        expiresAt: addDays(new Date(), input.validDays ?? this.settings.validDays),
      })
      .returning();
    return creditView(row!, await this.names([row!]));
  }

  async revoke(id: string) {
    const [row] = await this.db
      .update(credits)
      .set({ status: 'revoked', remaining: 0 })
      .where(eq(credits.id, id))
      .returning();
    if (!row) throw notFound('Credit not found', 'credit_not_found');
    return creditView(row, await this.names([row]));
  }
}
