import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest, forbidden, unauthorized } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  staffCredentials,
  staffMembers,
  staffMfaChallenges,
  staffRecoveryCodes,
  type IdentitySchema,
  type StaffMember,
} from '../../db/schema';
import { randomToken, type TokenHasher } from '../../shared/crypto';
import { IdentityEvents } from '../../shared/events';
import { secondsUntilResend } from '../../shared/one-time-tokens';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { hashPassword, verifyPassword } from '../../shared/password';
import { LOCKOUT_MS, MAX_FAILED_LOGINS } from '../login/login.service';
import type {
  IssuedStaffSession,
  StaffSessionMeta,
  StaffSessionService,
} from './staff-session.service';
import { STAFF_RESET_TTL_MS, type StaffTokens } from './staff-tokens';
import {
  newRecoveryCodes,
  newTotpSecret,
  normaliseRecoveryCode,
  otpauthUrl,
  verifyTotp,
  type SecretBox,
} from './totp';

/** The 2FA step after a correct password: 5 minutes and 5 tries. */
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_MFA_ATTEMPTS = 5;
export const STAFF_RESET_RESEND_MS = 45 * 1000;

export interface StaffAuthDeps {
  db: NodePgDatabase<IdentitySchema>;
  sessions: StaffSessionService;
  tokens: StaffTokens;
  hashToken: TokenHasher;
  secrets: SecretBox;
  logger: Logger;
  /** The admin web app; emails link to `${adminAppUrl}/auth/…`. */
  adminAppUrl: string;
  exposeSecretsInLogs: boolean;
}

/** What a correct password (or an accepted invite) returns: the 2FA step still to do. */
export interface MfaChallenge {
  /** setup: show the QR code first · verify: ask for the 6-digit code */
  mfa: 'setup' | 'verify';
  mfaToken: string;
  mfaTokenExpiresAt: Date;
}

export interface StaffSignIn {
  staff: StaffMember;
  session: IssuedStaffSession;
}

const invalidCredentials = () =>
  unauthorized('Email or password is incorrect', 'invalid_credentials');
const mfaTokenInvalid = () =>
  unauthorized('This sign-in step has expired. Log in again.', 'mfa_token_invalid');
const linkInvalid = () =>
  badRequest('This link is not valid. Ask for a new one.', undefined, 'link_invalid');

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

/** Checking a dummy hash for unknown emails makes them take as long as real ones. */
let dummyHash: Promise<string> | undefined;
async function timingDecoy(password: string) {
  dummyHash ??= hashPassword(randomToken());
  await verifyPassword(await dummyHash, password);
}

/**
 * Staff sign-in for the admin app. Every staff member must use an authenticator app:
 *   password → (first time: set up the app) → 6-digit code → signed in.
 * Accepting an invite sets the password and goes straight to setting up the app.
 */
export class StaffAuthService {
  constructor(private readonly deps: StaffAuthDeps) {}

  // ── Log in ──────────────────────────────────────────────────────────────────────────────────

  async login(email: string, password: string): Promise<MfaChallenge> {
    const { db } = this.deps;
    const staff = await db.query.staffMembers.findFirst({ where: eq(staffMembers.email, email) });
    const credential =
      staff &&
      (await db.query.staffCredentials.findFirst({
        where: eq(staffCredentials.staffId, staff.id),
      }));
    if (!staff || !credential) {
      await timingDecoy(password);
      throw invalidCredentials();
    }

    if (credential.lockedUntil && credential.lockedUntil > new Date()) {
      throw accountLocked(credential.lockedUntil);
    }
    if (!(await verifyPassword(credential.passwordHash, password))) {
      throw await this.recordFailure(staff.id, credential.lockedUntil);
    }
    if (staff.status !== 'active') {
      throw forbidden('This account is deactivated. Ask an admin.', 'account_disabled');
    }
    if (credential.failedAttempts > 0 || credential.lockedUntil) {
      await db
        .update(staffCredentials)
        .set({ failedAttempts: 0, lockedUntil: null })
        .where(eq(staffCredentials.staffId, staff.id));
    }
    return this.createChallenge(db, staff.id, credential.totpEnabledAt ? 'verify' : 'setup');
  }

  private async recordFailure(staffId: string, previousLock: Date | null): Promise<AppError> {
    const [row] = await this.deps.db
      .update(staffCredentials)
      .set({
        failedAttempts: previousLock ? 1 : sql`${staffCredentials.failedAttempts} + 1`,
        lockedUntil: null,
      })
      .where(eq(staffCredentials.staffId, staffId))
      .returning({ failedAttempts: staffCredentials.failedAttempts });
    if ((row?.failedAttempts ?? MAX_FAILED_LOGINS) >= MAX_FAILED_LOGINS) {
      const lockedUntil = new Date(Date.now() + LOCKOUT_MS);
      await this.deps.db
        .update(staffCredentials)
        .set({ failedAttempts: 0, lockedUntil })
        .where(eq(staffCredentials.staffId, staffId));
      return accountLocked(lockedUntil);
    }
    return invalidCredentials();
  }

  // ── 2FA ─────────────────────────────────────────────────────────────────────────────────────

  private async createChallenge(
    db: Db,
    staffId: string,
    step: 'setup' | 'verify',
  ): Promise<MfaChallenge> {
    const token = randomToken();
    const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MS);
    await db
      .insert(staffMfaChallenges)
      .values({ staffId, step, tokenHash: this.deps.hashToken(token), expiresAt });
    return { mfa: step, mfaToken: token, mfaTokenExpiresAt: expiresAt };
  }

  private async openChallenge(token: string, step: 'setup' | 'verify') {
    const challenge = await this.deps.db.query.staffMfaChallenges.findFirst({
      where: and(
        eq(staffMfaChallenges.tokenHash, this.deps.hashToken(token)),
        isNull(staffMfaChallenges.consumedAt),
        gt(staffMfaChallenges.expiresAt, new Date()),
      ),
    });
    if (!challenge) throw mfaTokenInvalid();
    if (challenge.step !== step) {
      throw badRequest(
        step === 'setup'
          ? 'Two-step verification is already set up. Enter your code.'
          : 'Set up your authenticator app first.',
        undefined,
        'mfa_wrong_step',
      );
    }
    const staff = await this.deps.db.query.staffMembers.findFirst({
      where: eq(staffMembers.id, challenge.staffId),
    });
    const credential = await this.deps.db.query.staffCredentials.findFirst({
      where: eq(staffCredentials.staffId, challenge.staffId),
    });
    if (!staff || !credential || staff.status !== 'active') throw mfaTokenInvalid();
    return { challenge, staff, credential };
  }

  /** A wrong code: counts it, and closes the step after 5. */
  private async wrongCode(challengeId: string): Promise<AppError> {
    const [row] = await this.deps.db
      .update(staffMfaChallenges)
      .set({ attempts: sql`${staffMfaChallenges.attempts} + 1` })
      .where(eq(staffMfaChallenges.id, challengeId))
      .returning({ attempts: staffMfaChallenges.attempts });
    const attempts = row?.attempts ?? MAX_MFA_ATTEMPTS;
    if (attempts >= MAX_MFA_ATTEMPTS) {
      await this.deps.db
        .update(staffMfaChallenges)
        .set({ consumedAt: new Date() })
        .where(eq(staffMfaChallenges.id, challengeId));
      return unauthorized('Too many wrong codes. Log in again.', 'mfa_token_invalid');
    }
    return new AppError(401, 'mfa_code_invalid', "That code doesn't match", undefined, {
      attemptsRemaining: MAX_MFA_ATTEMPTS - attempts,
    });
  }

  /** "Set up your authenticator app": a new secret for the QR code. Calling again replaces it. */
  async startSetup(mfaToken: string) {
    const { staff } = await this.openChallenge(mfaToken, 'setup');
    const secret = newTotpSecret();
    await this.deps.db
      .update(staffCredentials)
      .set({ totpPendingSecret: this.deps.secrets.seal(secret) })
      .where(eq(staffCredentials.staffId, staff.id));
    return { secret, otpauthUrl: otpauthUrl(secret, staff.email) };
  }

  /** The first code from the app: turns 2FA on, signs in, and returns recovery codes (shown once). */
  async confirmSetup(mfaToken: string, code: string, meta: StaffSessionMeta) {
    const { db, secrets, sessions } = this.deps;
    const { challenge, staff, credential } = await this.openChallenge(mfaToken, 'setup');
    if (!credential.totpPendingSecret) {
      throw badRequest('Start the set-up first.', undefined, 'mfa_setup_not_started');
    }
    const secret = secrets.open(credential.totpPendingSecret);
    const step = verifyTotp(secret, code);
    if (step === undefined) throw await this.wrongCode(challenge.id);

    const recoveryCodes = newRecoveryCodes();
    const session = await db.transaction(async (tx) => {
      if (!(await this.consumeChallenge(tx, challenge.id))) throw mfaTokenInvalid();
      await tx
        .update(staffCredentials)
        .set({
          totpSecret: credential.totpPendingSecret,
          totpPendingSecret: null,
          totpEnabledAt: new Date(),
          totpLastStep: step,
        })
        .where(eq(staffCredentials.staffId, staff.id));
      await this.replaceRecoveryCodes(tx, staff.id, recoveryCodes);
      return sessions.start(staff.id, meta, tx);
    });
    return { staff, session, recoveryCodes };
  }

  /** The 6-digit code (or a recovery code, for a lost phone). */
  async verify(
    mfaToken: string,
    input: { code?: string | undefined; recoveryCode?: string | undefined },
    meta: StaffSessionMeta,
  ) {
    const { db, secrets, sessions, hashToken } = this.deps;
    const { challenge, staff, credential } = await this.openChallenge(mfaToken, 'verify');
    if (!credential.totpSecret) throw mfaTokenInvalid();

    return db.transaction(async (tx) => {
      let recoveryCodesRemaining: number | undefined;
      if (input.code) {
        const step = verifyTotp(
          secrets.open(credential.totpSecret!),
          input.code,
          credential.totpLastStep,
        );
        if (step === undefined) throw await this.wrongCode(challenge.id);
        // Only one request may use this step (two tabs with the same code).
        const saved = await tx
          .update(staffCredentials)
          .set({ totpLastStep: step })
          .where(
            and(
              eq(staffCredentials.staffId, staff.id),
              credential.totpLastStep === null
                ? isNull(staffCredentials.totpLastStep)
                : eq(staffCredentials.totpLastStep, credential.totpLastStep),
            ),
          )
          .returning({ staffId: staffCredentials.staffId });
        if (saved.length === 0) throw await this.wrongCode(challenge.id);
      } else {
        const codeHash = hashToken(normaliseRecoveryCode(input.recoveryCode ?? ''));
        const used = await tx
          .update(staffRecoveryCodes)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(staffRecoveryCodes.staffId, staff.id),
              eq(staffRecoveryCodes.codeHash, codeHash),
              isNull(staffRecoveryCodes.usedAt),
            ),
          )
          .returning({ id: staffRecoveryCodes.id });
        if (used.length === 0) throw await this.wrongCode(challenge.id);
        recoveryCodesRemaining = await this.unusedRecoveryCodes(tx, staff.id);
      }
      if (!(await this.consumeChallenge(tx, challenge.id))) throw mfaTokenInvalid();
      const session = await sessions.start(staff.id, meta, tx);
      return { staff, session, recoveryCodesRemaining };
    });
  }

  private async consumeChallenge(db: Db, id: string): Promise<boolean> {
    const rows = await db
      .update(staffMfaChallenges)
      .set({ consumedAt: new Date() })
      .where(and(eq(staffMfaChallenges.id, id), isNull(staffMfaChallenges.consumedAt)))
      .returning({ id: staffMfaChallenges.id });
    return rows.length > 0;
  }

  async replaceRecoveryCodes(db: Db, staffId: string, codes: string[]) {
    await db
      .update(staffRecoveryCodes)
      .set({ usedAt: new Date() })
      .where(and(eq(staffRecoveryCodes.staffId, staffId), isNull(staffRecoveryCodes.usedAt)));
    await db
      .insert(staffRecoveryCodes)
      .values(codes.map((code) => ({ staffId, codeHash: this.deps.hashToken(code) })));
  }

  private async unusedRecoveryCodes(db: Db, staffId: string): Promise<number> {
    const rows = await db
      .select({ id: staffRecoveryCodes.id })
      .from(staffRecoveryCodes)
      .where(and(eq(staffRecoveryCodes.staffId, staffId), isNull(staffRecoveryCodes.usedAt)));
    return rows.length;
  }

  /** Checks a 6-digit code for someone already signed in (e.g. before new recovery codes). */
  async checkCode(staffId: string, code: string): Promise<void> {
    const credential = await this.deps.db.query.staffCredentials.findFirst({
      where: eq(staffCredentials.staffId, staffId),
    });
    if (!credential?.totpSecret) throw badRequest('Two-step verification is not set up.');
    const step = verifyTotp(
      this.deps.secrets.open(credential.totpSecret),
      code,
      credential.totpLastStep,
    );
    if (step === undefined) {
      throw new AppError(401, 'mfa_code_invalid', "That code doesn't match");
    }
    await this.deps.db
      .update(staffCredentials)
      .set({ totpLastStep: step })
      .where(eq(staffCredentials.staffId, staffId));
  }

  // ── Invites ─────────────────────────────────────────────────────────────────────────────────

  /** Before showing "Set up your account": is the invite still good, and for whom? */
  async checkInvite(token: string) {
    const { staff, row } = await this.usableLink(token, 'invite');
    return { email: staff.email, fullName: staff.fullName, expiresAt: row.expiresAt };
  }

  /** Sets the name and password, then continues to authenticator set-up. */
  async acceptInvite(token: string, password: string, fullName?: string): Promise<MfaChallenge> {
    const { db, tokens } = this.deps;
    const { staff } = await this.usableLink(token, 'invite');
    if (staff.status !== 'invited') throw linkInvalid();
    const passwordHash = await hashPassword(password);

    return db.transaction(async (tx) => {
      const used = await tokens.consume(tx, token, 'invite');
      if (!used) throw linkInvalid();
      await tx
        .update(staffMembers)
        .set({ status: 'active', ...(fullName ? { fullName } : {}) })
        .where(eq(staffMembers.id, staff.id));
      await tx
        .insert(staffCredentials)
        .values({ staffId: staff.id, passwordHash })
        .onConflictDoUpdate({
          target: staffCredentials.staffId,
          set: {
            passwordHash,
            passwordChangedAt: new Date(),
            failedAttempts: 0,
            lockedUntil: null,
          },
        });
      return this.createChallenge(tx, staff.id, 'setup');
    });
  }

  // ── Forgot password ─────────────────────────────────────────────────────────────────────────

  /** Always the same answer, so the form can't be used to find staff accounts. */
  async requestReset(email: string) {
    const { db, tokens } = this.deps;
    const answer = {
      email,
      resendAvailableAt: new Date(Date.now() + STAFF_RESET_RESEND_MS),
    };
    const staff = await db.query.staffMembers.findFirst({ where: eq(staffMembers.email, email) });
    if (!staff || staff.status !== 'active') return answer;

    const wait = secondsUntilResend(
      await tokens.lastIssuedAt(staff.id, 'password_reset'),
      STAFF_RESET_RESEND_MS,
    );
    if (wait > 0) return { ...answer, resendAvailableAt: new Date(Date.now() + wait * 1000) };

    await db.transaction(async (tx) => {
      const { token, row } = await tokens.issue(tx, staff.id, 'password_reset', STAFF_RESET_TTL_MS);
      const link = `${this.deps.adminAppUrl}/auth/reset-password?token=${token}`;
      await enqueueEvent(tx, IdentityEvents.staffPasswordResetRequested, {
        staffId: staff.id,
        fullName: staff.fullName,
        email: staff.email,
        link,
        expiresAt: row.expiresAt.toISOString(),
      });
      if (this.deps.exposeSecretsInLogs) {
        this.deps.logger.info(
          { devPreview: { email: staff.email, link } },
          'DEV ONLY: staff reset link',
        );
      }
    });
    return answer;
  }

  async checkReset(token: string) {
    const { staff } = await this.usableLink(token, 'password_reset');
    return { email: staff.email };
  }

  /** New password; every admin session ends. The authenticator app stays the same. */
  async reset(token: string, password: string) {
    const { db, tokens, sessions } = this.deps;
    const { staff } = await this.usableLink(token, 'password_reset');
    if (staff.status !== 'active') throw linkInvalid();
    const passwordHash = await hashPassword(password);

    await db.transaction(async (tx) => {
      const used = await tokens.consume(tx, token, 'password_reset');
      if (!used) throw linkInvalid();
      await tx
        .update(staffCredentials)
        .set({ passwordHash, passwordChangedAt: new Date(), failedAttempts: 0, lockedUntil: null })
        .where(eq(staffCredentials.staffId, staff.id));
      await sessions.revokeAll(staff.id, tx);
      await enqueueEvent(tx, IdentityEvents.staffPasswordChanged, {
        staffId: staff.id,
        fullName: staff.fullName,
        email: staff.email,
        changedAt: new Date().toISOString(),
      });
    });
  }

  /** Throws 410 link_expired (with the email) or 400 link_invalid. */
  private async usableLink(token: string, purpose: 'invite' | 'password_reset') {
    const { db, tokens } = this.deps;
    const row = await tokens.find(token, purpose);
    const staff =
      row && (await db.query.staffMembers.findFirst({ where: eq(staffMembers.id, row.staffId) }));
    if (!row || !staff || staff.status === 'deactivated') throw linkInvalid();
    if (row.consumedAt || row.expiresAt <= new Date()) {
      throw new AppError(410, 'link_expired', 'This link has expired', undefined, {
        email: staff.email,
      });
    }
    return { staff, row };
  }
}
