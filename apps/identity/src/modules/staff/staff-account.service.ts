import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest } from '@ryh/http';
import { staffCredentials, staffMembers, type IdentitySchema } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import { hashPassword, verifyPassword } from '../../shared/password';
import type { StaffAuthService } from './staff-auth.service';
import type { StaffSessionService } from './staff-session.service';
import { newRecoveryCodes } from './totp';
import { describeOneStaff } from './staff-view';

/** The signed-in staff member's own account: profile, password, recovery codes. */
export class StaffAccountService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly sessions: StaffSessionService,
    private readonly auth: StaffAuthService,
  ) {}

  me(staffId: string) {
    return describeOneStaff(this.db, staffId);
  }

  async updateName(staffId: string, fullName: string) {
    await this.db.update(staffMembers).set({ fullName }).where(eq(staffMembers.id, staffId));
    return this.me(staffId);
  }

  /** Other admin sessions end; this one stays signed in. */
  async changePassword(
    staffId: string,
    sessionId: string | undefined,
    input: { currentPassword: string; newPassword: string },
  ) {
    const credential = await this.db.query.staffCredentials.findFirst({
      where: eq(staffCredentials.staffId, staffId),
    });
    if (!credential || !(await verifyPassword(credential.passwordHash, input.currentPassword))) {
      throw new AppError(400, 'invalid_password', 'Your current password is wrong', [
        { field: 'currentPassword', message: 'Your current password is wrong' },
      ]);
    }
    if (input.currentPassword === input.newPassword) {
      throw badRequest('Choose a new password', [
        { field: 'newPassword', message: 'Choose a password you are not using now' },
      ]);
    }
    const passwordHash = await hashPassword(input.newPassword);
    const staff = await this.me(staffId);
    await this.db.transaction(async (tx) => {
      await tx
        .update(staffCredentials)
        .set({ passwordHash, passwordChangedAt: new Date() })
        .where(eq(staffCredentials.staffId, staffId));
      await this.sessions.revokeAll(staffId, tx, sessionId);
      await enqueueEvent(tx, IdentityEvents.staffPasswordChanged, {
        staffId,
        fullName: staff.fullName,
        email: staff.email,
        changedAt: new Date().toISOString(),
      });
    });
    return { passwordUpdated: true, passwordChangedAt: new Date() };
  }

  /** New recovery codes (the old ones stop working). Needs a current authenticator code. */
  async regenerateRecoveryCodes(staffId: string, code: string) {
    await this.auth.checkCode(staffId, code);
    const recoveryCodes = newRecoveryCodes();
    await this.db.transaction((tx) => this.auth.replaceRecoveryCodes(tx, staffId, recoveryCodes));
    return { recoveryCodes };
  }
}
