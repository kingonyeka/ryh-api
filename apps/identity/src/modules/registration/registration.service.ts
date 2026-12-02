import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { isUniqueViolation } from '@ryh/db';
import { AppError, conflict, notFound, tooManyRequests, unauthorized } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  passwordCredentials,
  registrations,
  users,
  type IdentitySchema,
  type Registration,
  type User,
} from '../../db/schema';
import { randomCode, randomToken, safeEqual, type TokenHasher } from '../../shared/crypto';
import { IdentityEvents } from '../../shared/events';
import { maskPhone } from '../../shared/fields';
import { enqueueEvent } from '../../shared/outbox';
import { hashPassword } from '../../shared/password';
import type { IssuedSession, SessionMeta, SessionService } from '../sessions/session.service';
import type { StartRegistrationInput } from './registration.schemas';

/** From the screens: "It expires after 10 minutes" and "request another code in 00:30". */
export const CODE_TTL_MS = 10 * 60 * 1000;
export const RESEND_AFTER_MS = 30 * 1000;
/** Wrong guesses before the code stops working (a new code must be requested). */
export const MAX_CODE_ATTEMPTS = 5;
/** Time allowed between verifying the code and creating the password. */
export const COMPLETION_TTL_MS = 30 * 60 * 1000;

export interface RegistrationDeps {
  db: NodePgDatabase<IdentitySchema>;
  sessions: SessionService;
  hashToken: TokenHasher;
  logger: Logger;
  /** Local development only: log codes so you can sign up without the comms service. */
  exposeSecretsInLogs: boolean;
}

const codeInvalid = (attemptsRemaining: number) =>
  new AppError(400, 'code_invalid', 'That code is invalid or has expired', undefined, {
    attemptsRemaining,
  });

/** The three-step sign-up: details → 6-digit code (SMS + email) → password → signed in. */
export class RegistrationService {
  constructor(private readonly deps: RegistrationDeps) {}

  /** Step 1. Also used for "Wrong email or number? Go back and edit". */
  async start(input: StartRegistrationInput) {
    const { db } = this.deps;
    await this.assertAvailable(input.email, input.phone);

    // Stop the same email being used to fire off codes faster than the resend timer allows.
    const latest = await db.query.registrations.findFirst({
      where: eq(registrations.email, input.email),
      orderBy: desc(registrations.codeSentAt),
    });
    if (latest && !latest.completedAt) this.assertResendAllowed(latest);

    const code = randomCode();
    const now = new Date();

    const registration = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(registrations)
        .values({
          ...input,
          codeHash: this.deps.hashToken(code),
          codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
          codeSentAt: now,
        })
        .returning();
      await this.queueCode(tx, created!, code);
      return created!;
    });

    return this.describe(registration);
  }

  /** "Didn't get it? Resend code". Only the newest code works afterwards. */
  async resend(registrationId: string) {
    const registration = await this.findOpen(registrationId);
    this.assertResendAllowed(registration);

    const code = randomCode();
    const now = new Date();

    const updated = await this.deps.db.transaction(async (tx) => {
      const [row] = await tx
        .update(registrations)
        .set({
          codeHash: this.deps.hashToken(code),
          codeAttempts: 0,
          codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
          codeSentAt: now,
        })
        .where(eq(registrations.id, registration.id))
        .returning();
      await this.queueCode(tx, row!, code);
      return row!;
    });

    return this.describe(updated);
  }

  /** Step 2. A correct code returns a short-lived token for step 3. */
  async verify(registrationId: string, code: string) {
    const { db, hashToken } = this.deps;
    const registration = await this.findOpen(registrationId);

    if (registration.codeAttempts >= MAX_CODE_ATTEMPTS) {
      throw tooManyRequests('Too many wrong codes. Request a new code.', 'too_many_attempts');
    }

    const expired = registration.codeExpiresAt <= new Date();
    if (expired || !safeEqual(registration.codeHash, hashToken(code))) {
      const [counted] = await db
        .update(registrations)
        .set({ codeAttempts: sql`${registrations.codeAttempts} + 1` })
        .where(eq(registrations.id, registration.id))
        .returning({ attempts: registrations.codeAttempts });
      throw codeInvalid(Math.max(MAX_CODE_ATTEMPTS - (counted?.attempts ?? MAX_CODE_ATTEMPTS), 0));
    }

    const registrationToken = randomToken();
    const expiresAt = new Date(Date.now() + COMPLETION_TTL_MS);
    await db
      .update(registrations)
      .set({
        verifiedAt: new Date(),
        completionTokenHash: hashToken(registrationToken),
        completionTokenExpiresAt: expiresAt,
      })
      .where(eq(registrations.id, registration.id));

    return { registrationToken, expiresAt };
  }

  /** Step 3. Creates the account (email and phone verified), then signs the member in. */
  async complete(
    registrationToken: string,
    password: string,
    meta: SessionMeta,
  ): Promise<{ user: User; session: IssuedSession }> {
    const { db, hashToken, sessions } = this.deps;

    const registration = await db.query.registrations.findFirst({
      where: and(
        eq(registrations.completionTokenHash, hashToken(registrationToken)),
        isNull(registrations.completedAt),
      ),
    });
    if (
      !registration?.completionTokenExpiresAt ||
      registration.completionTokenExpiresAt <= new Date()
    ) {
      throw unauthorized(
        'This sign-up has expired. Start again to get a new code.',
        'registration_token_invalid',
      );
    }

    // Hashing is deliberately slow, so do it before opening the transaction.
    const passwordHash = await hashPassword(password);

    try {
      return await db.transaction(async (tx) => {
        const verifiedAt = registration.verifiedAt ?? new Date();
        const [user] = await tx
          .insert(users)
          .values({
            fullName: registration.fullName,
            email: registration.email,
            phone: registration.phone,
            emailVerifiedAt: verifiedAt,
            phoneVerifiedAt: verifiedAt,
          })
          .returning();

        await tx.insert(passwordCredentials).values({ userId: user!.id, passwordHash });
        await tx
          .update(registrations)
          .set({ completedAt: new Date(), completionTokenHash: null })
          .where(eq(registrations.id, registration.id));
        await enqueueEvent(tx, IdentityEvents.userRegistered, {
          userId: user!.id,
          fullName: user!.fullName,
          email: user!.email,
          phone: user!.phone,
        });

        const session = await sessions.start(user!, meta, tx);
        return { user: user!, session };
      });
    } catch (err) {
      // Someone finished signing up with the same email or phone a moment earlier.
      if (isUniqueViolation(err, 'users_email_key')) throw this.emailTaken();
      if (isUniqueViolation(err, 'users_phone_key')) throw this.phoneTaken();
      throw err;
    }
  }

  private async assertAvailable(email: string, phone: string) {
    const { db } = this.deps;
    if (await db.query.users.findFirst({ where: eq(users.email, email), columns: { id: true } })) {
      throw this.emailTaken();
    }
    if (await db.query.users.findFirst({ where: eq(users.phone, phone), columns: { id: true } })) {
      throw this.phoneTaken();
    }
  }

  private assertResendAllowed(registration: Registration) {
    const waitMs = registration.codeSentAt.getTime() + RESEND_AFTER_MS - Date.now();
    if (waitMs > 0) {
      throw tooManyRequests('Please wait before requesting another code.', 'resend_too_soon', {
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }
  }

  private async findOpen(registrationId: string): Promise<Registration> {
    const registration = await this.deps.db.query.registrations.findFirst({
      where: and(eq(registrations.id, registrationId), isNull(registrations.completedAt)),
    });
    if (!registration) {
      throw notFound('This sign-up was not found. Start again.', 'registration_not_found');
    }
    return registration;
  }

  private async queueCode(
    tx: Parameters<typeof enqueueEvent>[0],
    registration: Registration,
    code: string,
  ) {
    await enqueueEvent(tx, IdentityEvents.registrationCodeRequested, {
      registrationId: registration.id,
      fullName: registration.fullName,
      email: registration.email,
      phone: registration.phone,
      code,
      expiresAt: registration.codeExpiresAt.toISOString(),
    });
    if (this.deps.exposeSecretsInLogs) {
      this.deps.logger.info(
        { devPreview: { email: registration.email, registrationCode: code } },
        'DEV ONLY: registration code',
      );
    }
  }

  private describe(registration: Registration) {
    return {
      registrationId: registration.id,
      email: registration.email,
      phoneMasked: maskPhone(registration.phone),
      codeExpiresAt: registration.codeExpiresAt,
      resendAvailableAt: new Date(registration.codeSentAt.getTime() + RESEND_AFTER_MS),
    };
  }

  private emailTaken() {
    return conflict('You already have an account. Log in instead.', 'email_already_registered');
  }

  private phoneTaken() {
    return conflict(
      'This mobile number is already used by another account.',
      'phone_already_registered',
    );
  }
}
