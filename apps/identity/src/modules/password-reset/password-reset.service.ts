import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { passwordCredentials, users, type IdentitySchema } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { secondsUntilResend, type OneTimeTokens } from '../../shared/one-time-tokens';
import { enqueueEvent } from '../../shared/outbox';
import { hashPassword } from '../../shared/password';
import type { SessionService } from '../sessions/session.service';

/** From the screens: "It works for 30 minutes" and "resend in 0:45". */
export const RESET_LINK_TTL_MS = 30 * 60 * 1000;
export const RESET_LINK_RESEND_MS = 45 * 1000;

export interface PasswordResetDeps {
  db: NodePgDatabase<IdentitySchema>;
  tokens: OneTimeTokens;
  sessions: SessionService;
  logger: Logger;
  /** The client app; the email links to `${appUrl}/auth/reset-password?token=…`. */
  appUrl: string;
  exposeSecretsInLogs: boolean;
}

const linkInvalid = () =>
  badRequest('This reset link is not valid. Request a new one.', undefined, 'link_invalid');

/**
 * Forgot password. Requesting a link always gives the same answer ("If an account uses this
 * email…"), so this form can't be used to find out who has an account.
 */
export class PasswordResetService {
  constructor(private readonly deps: PasswordResetDeps) {}

  async request(email: string) {
    const { db, tokens } = this.deps;
    const answer = { email, resendAvailableAt: new Date(Date.now() + RESET_LINK_RESEND_MS) };

    const user = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (!user || user.status !== 'active') return answer;

    // Within the resend timer: quietly don't send again (an error would reveal the account).
    const wait = secondsUntilResend(
      await tokens.lastIssuedAt(user.id, 'password_reset'),
      RESET_LINK_RESEND_MS,
    );
    if (wait > 0) return { ...answer, resendAvailableAt: new Date(Date.now() + wait * 1000) };

    await db.transaction(async (tx) => {
      const { token, row } = await tokens.issue(tx, {
        userId: user.id,
        purpose: 'password_reset',
        ttlMs: RESET_LINK_TTL_MS,
      });
      const link = `${this.deps.appUrl}/auth/reset-password?token=${token}`;
      await enqueueEvent(tx, IdentityEvents.passwordResetRequested, {
        userId: user.id,
        fullName: user.fullName,
        email: user.email,
        link,
        expiresAt: row.expiresAt.toISOString(),
      });
      if (this.deps.exposeSecretsInLogs) {
        this.deps.logger.info({ devPreview: { email: user.email, link } }, 'DEV ONLY: reset link');
      }
    });

    return answer;
  }

  /** Before showing the form: is the link still good? */
  async check(token: string) {
    const { email } = await this.usableToken(token);
    return { email };
  }

  /** Sets the new password, then signs out every device. The member logs in again. */
  async reset(token: string, password: string) {
    const { db, tokens, sessions } = this.deps;
    await this.usableToken(token);
    const passwordHash = await hashPassword(password);

    await db.transaction(async (tx) => {
      const used = await tokens.consume(tx, token, 'password_reset');
      if (!used) throw linkInvalid();

      // Upsert: Google/Apple accounts without a password can set one this way.
      await tx
        .insert(passwordCredentials)
        .values({ userId: used.userId, passwordHash })
        .onConflictDoUpdate({
          target: passwordCredentials.userId,
          set: {
            passwordHash,
            passwordChangedAt: new Date(),
            failedAttempts: 0,
            lockedUntil: null,
            updatedAt: new Date(),
          },
        });
      await sessions.revokeAll(used.userId, tx);

      const user = await tx.query.users.findFirst({ where: eq(users.id, used.userId) });
      await enqueueEvent(tx, IdentityEvents.passwordChanged, {
        userId: used.userId,
        fullName: user?.fullName,
        email: user?.email,
        changedAt: new Date().toISOString(),
      });
    });
  }

  /** Throws "expired" (with the email, for the "Send a new reset link" form) or "invalid". */
  private async usableToken(token: string) {
    const { db, tokens } = this.deps;
    const row = await tokens.find(token, 'password_reset');
    const user = row && (await db.query.users.findFirst({ where: eq(users.id, row.userId) }));
    if (!row || !user || user.status !== 'active') throw linkInvalid();

    if (row.expiresAt <= new Date() || row.consumedAt) {
      throw new AppError(410, 'reset_link_expired', 'This link has expired', undefined, {
        email: user.email,
        sentAt: row.createdAt,
        expiredAt:
          row.consumedAt && row.consumedAt < row.expiresAt ? row.consumedAt : row.expiresAt,
      });
    }
    return { email: user.email };
  }
}
