import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { staffTokens, type IdentitySchema } from '../../db/schema';
import { randomToken, type TokenHasher } from '../../shared/crypto';
import type { Db } from '../../shared/outbox';

export type StaffTokenPurpose = (typeof staffTokens.$inferSelect)['purpose'];
export type StaffToken = typeof staffTokens.$inferSelect;

/** Invite links: 72 hours. Reset links: 30 minutes (as for members). */
export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
export const STAFF_RESET_TTL_MS = 30 * 60 * 1000;

/** Single-use emailed links for staff. A new link cancels older unused ones of the same kind. */
export class StaffTokens {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly hashToken: TokenHasher,
  ) {}

  async issue(db: Db, staffId: string, purpose: StaffTokenPurpose, ttlMs: number) {
    await this.cancel(db, staffId, purpose);
    const token = randomToken();
    const [row] = await db
      .insert(staffTokens)
      .values({
        staffId,
        purpose,
        tokenHash: this.hashToken(token),
        expiresAt: new Date(Date.now() + ttlMs),
      })
      .returning();
    return { token, row: row! };
  }

  async cancel(db: Db, staffId: string, purpose: StaffTokenPurpose) {
    await db
      .update(staffTokens)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(staffTokens.staffId, staffId),
          eq(staffTokens.purpose, purpose),
          isNull(staffTokens.consumedAt),
        ),
      );
  }

  /** When the latest link of this kind was sent (for the resend timer). */
  async lastIssuedAt(staffId: string, purpose: StaffTokenPurpose): Promise<Date | undefined> {
    const latest = await this.db.query.staffTokens.findFirst({
      where: and(eq(staffTokens.staffId, staffId), eq(staffTokens.purpose, purpose)),
      orderBy: desc(staffTokens.createdAt),
      columns: { createdAt: true },
    });
    return latest?.createdAt;
  }

  find(token: string, purpose: StaffTokenPurpose) {
    return this.db.query.staffTokens.findFirst({
      where: and(
        eq(staffTokens.tokenHash, this.hashToken(token)),
        eq(staffTokens.purpose, purpose),
      ),
    });
  }

  /** Uses a token. Atomic: of two simultaneous clicks only one succeeds. */
  async consume(db: Db, token: string, purpose: StaffTokenPurpose) {
    const [row] = await db
      .update(staffTokens)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(staffTokens.tokenHash, this.hashToken(token)),
          eq(staffTokens.purpose, purpose),
          isNull(staffTokens.consumedAt),
          gt(staffTokens.expiresAt, new Date()),
        ),
      )
      .returning();
    return row;
  }
}
