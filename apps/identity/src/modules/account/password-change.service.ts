import { and, eq, isNull, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { badRequest } from '@ryh/http';
import { passwordCredentials, sessions, type IdentitySchema } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import { hashPassword, verifyPassword } from '../../shared/password';
import type { AccountService } from './account.service';

const fieldError = (field: string, message: string, code: string) =>
  badRequest(message, [{ field, message }], code);

/**
 * Security → Change password. "You'll stay signed in on this device. Other devices will be
 * signed out." A confirmation email goes out through the comms service.
 */
export class PasswordChangeService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly account: AccountService,
  ) {}

  async change(
    userId: string,
    currentSessionId: string | undefined,
    input: { currentPassword?: string | undefined; newPassword: string },
  ) {
    const user = await this.account.activeUser(userId);
    const credential = await this.db.query.passwordCredentials.findFirst({
      where: eq(passwordCredentials.userId, userId),
    });

    if (credential) {
      if (!input.currentPassword) {
        throw fieldError(
          'currentPassword',
          'Enter your current password',
          'current_password_required',
        );
      }
      if (!(await verifyPassword(credential.passwordHash, input.currentPassword))) {
        throw fieldError(
          'currentPassword',
          'That password is not right',
          'current_password_invalid',
        );
      }
      if (input.currentPassword === input.newPassword) {
        throw fieldError(
          'newPassword',
          'Choose a password you have not used here',
          'password_unchanged',
        );
      }
    }

    // The fourth rule on the screen: "Not your email".
    const localPart = user.email.split('@')[0]!.toLowerCase();
    const lowered = input.newPassword.toLowerCase();
    if (lowered.includes(user.email) || (localPart.length >= 4 && lowered.includes(localPart))) {
      throw fieldError(
        'newPassword',
        "Don't use your email in your password",
        'password_contains_email',
      );
    }

    const passwordHash = await hashPassword(input.newPassword);
    const now = new Date();

    const signedOut = await this.db.transaction(async (tx) => {
      await tx
        .insert(passwordCredentials)
        .values({ userId, passwordHash, passwordChangedAt: now })
        .onConflictDoUpdate({
          target: passwordCredentials.userId,
          set: { passwordHash, passwordChangedAt: now, failedAttempts: 0, lockedUntil: null },
        });

      // Every other device is signed out; this one stays signed in.
      const ended = await tx
        .update(sessions)
        .set({ revokedAt: now })
        .where(
          and(
            eq(sessions.userId, userId),
            isNull(sessions.revokedAt),
            ...(currentSessionId ? [ne(sessions.id, currentSessionId)] : []),
          ),
        )
        .returning({ id: sessions.id });

      await enqueueEvent(tx, IdentityEvents.passwordChanged, {
        userId,
        fullName: user.fullName,
        email: user.email,
        changedAt: now.toISOString(),
      });
      return ended.length;
    });

    return { passwordUpdated: true, passwordChangedAt: now, otherDevicesSignedOut: signedOut };
  }
}
