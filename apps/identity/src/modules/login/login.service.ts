import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, forbidden, unauthorized } from '@ryh/http';
import { passwordCredentials, users, type IdentitySchema, type User } from '../../db/schema';
import { maskEmail } from '../../shared/fields';
import { verifyPassword } from '../../shared/password';
import type { IssuedSession, SessionMeta, SessionService } from '../sessions/session.service';

/** From the screen: "2 tries left before we pause log-in for 15 minutes". */
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

const accountLocked = (lockedUntil: Date) =>
  new AppError(
    423,
    'account_locked',
    'Too many wrong passwords. Log-in is paused for 15 minutes.',
    undefined,
    {
      retryAfterSeconds: Math.max(Math.ceil((lockedUntil.getTime() - Date.now()) / 1000), 1),
      lockedUntil,
    },
  );

/**
 * Email + password log-in. Wrong passwords are counted per account; the fifth in a row pauses
 * log-in for 15 minutes. While paused, even the right password is refused, so guessing
 * can't continue. (Per-IP limits are added at the API gateway.)
 */
export class LoginService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly sessions: SessionService,
  ) {}

  async login(
    email: string,
    password: string,
    meta: SessionMeta,
  ): Promise<{ user: User; session: IssuedSession }> {
    const user = await this.db.query.users.findFirst({ where: eq(users.email, email) });
    if (!user) {
      // The design shows "We couldn't find that account · No account uses t•••@example.com".
      throw new AppError(404, 'account_not_found', "We couldn't find that account", undefined, {
        maskedEmail: maskEmail(email),
      });
    }

    const credential = await this.db.query.passwordCredentials.findFirst({
      where: eq(passwordCredentials.userId, user.id),
    });
    if (!credential) {
      // Signed up with Google or Apple, so there's no password to check.
      throw unauthorized(
        'This account has no password yet. Use Google, Apple or a sign-in link.',
        'password_not_set',
      );
    }

    if (credential.lockedUntil && credential.lockedUntil > new Date()) {
      throw accountLocked(credential.lockedUntil);
    }

    if (!(await verifyPassword(credential.passwordHash, password))) {
      throw await this.recordFailure(user.id, credential.lockedUntil);
    }

    if (user.status !== 'active') {
      throw forbidden('This account is disabled. Contact support.', 'account_disabled');
    }

    if (credential.failedAttempts > 0 || credential.lockedUntil) {
      await this.db
        .update(passwordCredentials)
        .set({ failedAttempts: 0, lockedUntil: null })
        .where(eq(passwordCredentials.userId, user.id));
    }

    const session = await this.sessions.start(user, meta);
    return { user, session };
  }

  /** Counts a wrong password and returns the error to show. Atomic, so parallel guesses all count. */
  private async recordFailure(userId: string, previousLock: Date | null): Promise<AppError> {
    // An expired lock starts a fresh count.
    const startFresh = previousLock !== null;
    const [row] = await this.db
      .update(passwordCredentials)
      .set({
        failedAttempts: startFresh ? 1 : sql`${passwordCredentials.failedAttempts} + 1`,
        lockedUntil: null,
      })
      .where(eq(passwordCredentials.userId, userId))
      .returning({ failedAttempts: passwordCredentials.failedAttempts });

    const attempts = row?.failedAttempts ?? MAX_FAILED_LOGINS;
    if (attempts >= MAX_FAILED_LOGINS) {
      const lockedUntil = new Date(Date.now() + LOCKOUT_MS);
      await this.db
        .update(passwordCredentials)
        .set({ failedAttempts: 0, lockedUntil })
        .where(eq(passwordCredentials.userId, userId));
      return accountLocked(lockedUntil);
    }

    return new AppError(401, 'invalid_password', "That password doesn't match", undefined, {
      attemptsRemaining: MAX_FAILED_LOGINS - attempts,
    });
  }
}
