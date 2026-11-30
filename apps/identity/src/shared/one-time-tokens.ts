import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { oneTimeTokens, type IdentitySchema } from '../db/schema';
import { randomToken, type TokenHasher } from './crypto';
import type { Db } from './outbox';

export type TokenPurpose = (typeof oneTimeTokens.$inferSelect)['purpose'];
export type OneTimeToken = typeof oneTimeTokens.$inferSelect;

/**
 * Single-use tokens for emailed links (sign-in links, reset links). The raw token only ever
 * appears in the email; the database keeps an HMAC. Issuing a new link cancels older unused
 * ones, so only the most recent email works.
 */
export class OneTimeTokens {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly hashToken: TokenHasher,
  ) {}

  async issue(
    db: Db,
    input: { userId: string; purpose: TokenPurpose; ttlMs: number; persistentSession?: boolean },
  ): Promise<{ token: string; row: OneTimeToken }> {
    const now = new Date();
    await db
      .update(oneTimeTokens)
      .set({ consumedAt: now })
      .where(
        and(
          eq(oneTimeTokens.userId, input.userId),
          eq(oneTimeTokens.purpose, input.purpose),
          isNull(oneTimeTokens.consumedAt),
        ),
      );

    const token = randomToken();
    const [row] = await db
      .insert(oneTimeTokens)
      .values({
        userId: input.userId,
        purpose: input.purpose,
        tokenHash: this.hashToken(token),
        persistentSession: input.persistentSession ?? false,
        expiresAt: new Date(now.getTime() + input.ttlMs),
      })
      .returning();
    return { token, row: row! };
  }

  /** When the latest link of this kind was sent (for the resend timer). */
  async lastIssuedAt(userId: string, purpose: TokenPurpose): Promise<Date | undefined> {
    const latest = await this.db.query.oneTimeTokens.findFirst({
      where: and(eq(oneTimeTokens.userId, userId), eq(oneTimeTokens.purpose, purpose)),
      orderBy: desc(oneTimeTokens.createdAt),
      columns: { createdAt: true },
    });
    return latest?.createdAt;
  }

  /** Looks a token up without using it (e.g. to show "This link has expired"). */
  find(token: string, purpose: TokenPurpose): Promise<OneTimeToken | undefined> {
    return this.db.query.oneTimeTokens.findFirst({
      where: and(
        eq(oneTimeTokens.tokenHash, this.hashToken(token)),
        eq(oneTimeTokens.purpose, purpose),
      ),
    });
  }

  /**
   * Uses a token. Atomic: of two simultaneous clicks only one succeeds. Returns undefined
   * for unknown, used or expired tokens.
   */
  async consume(db: Db, token: string, purpose: TokenPurpose): Promise<OneTimeToken | undefined> {
    const [row] = await db
      .update(oneTimeTokens)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(oneTimeTokens.tokenHash, this.hashToken(token)),
          eq(oneTimeTokens.purpose, purpose),
          isNull(oneTimeTokens.consumedAt),
          gt(oneTimeTokens.expiresAt, new Date()),
        ),
      )
      .returning();
    return row;
  }
}

/** Seconds left on a resend timer, or 0 if a new link may be sent now. */
export function secondsUntilResend(lastIssuedAt: Date | undefined, cooldownMs: number): number {
  if (!lastIssuedAt) return 0;
  return Math.max(Math.ceil((lastIssuedAt.getTime() + cooldownMs - Date.now()) / 1000), 0);
}
