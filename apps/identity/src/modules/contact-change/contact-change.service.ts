import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { isUniqueViolation } from '@ryh/db';
import { AppError, badRequest, conflict, notFound, tooManyRequests } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { contactChanges, users, type ContactChange, type IdentitySchema } from '../../db/schema';
import { randomCode, safeEqual, type TokenHasher } from '../../shared/crypto';
import { IdentityEvents } from '../../shared/events';
import { maskEmail, maskPhone } from '../../shared/fields';
import { enqueueEvent } from '../../shared/outbox';
import type { AccountService } from '../account/account.service';

/** Same timings as sign-up: the code lasts 10 minutes, a new one can be sent after 30 seconds. */
export const CHANGE_CODE_TTL_MS = 10 * 60 * 1000;
export const CHANGE_RESEND_MS = 30 * 1000;
export const MAX_CHANGE_ATTEMPTS = 5;

export type ContactKind = ContactChange['kind'];

export interface ContactChangeDeps {
  db: NodePgDatabase<IdentitySchema>;
  account: AccountService;
  hashToken: TokenHasher;
  logger: Logger;
  exposeSecretsInLogs: boolean;
}

const mask = (kind: ContactKind, value: string) =>
  kind === 'email' ? maskEmail(value) : maskPhone(value);

const taken = (kind: ContactKind) =>
  kind === 'email'
    ? conflict('Another account already uses this email', 'email_taken')
    : conflict('Another account already uses this number', 'phone_taken');

/**
 * Changing the email or mobile number on the Profile tab. The new address must prove it
 * belongs to the member: a 6-digit code goes there, and only entering it makes the change.
 * The old address is then told, in case it wasn't them.
 */
export class ContactChangeService {
  constructor(private readonly deps: ContactChangeDeps) {}

  /** Step 1: send a code to the new email or phone. */
  async request(userId: string, kind: ContactKind, newValue: string) {
    const { db, hashToken, account } = this.deps;
    const user = await account.activeUser(userId);

    const current = kind === 'email' ? user.email : user.phone;
    if (current === newValue) {
      throw badRequest(
        `That is already your ${kind === 'email' ? 'email' : 'number'}`,
        undefined,
        'unchanged',
      );
    }
    const column = kind === 'email' ? users.email : users.phone;
    const owner = await db.query.users.findFirst({
      where: and(eq(column, newValue), ne(users.id, userId)),
      columns: { id: true },
    });
    if (owner) throw taken(kind);

    const latest = await this.latestOpen(userId, kind);
    if (latest) {
      const wait = Math.ceil((latest.codeSentAt.getTime() + CHANGE_RESEND_MS - Date.now()) / 1000);
      if (wait > 0) {
        throw tooManyRequests('Please wait before asking for another code', 'resend_too_soon', {
          retryAfterSeconds: wait,
        });
      }
    }

    const code = randomCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CHANGE_CODE_TTL_MS);

    await db.transaction(async (tx) => {
      // Only the newest code works.
      await tx
        .update(contactChanges)
        .set({ closedAt: now })
        .where(
          and(
            eq(contactChanges.userId, userId),
            eq(contactChanges.kind, kind),
            isNull(contactChanges.closedAt),
          ),
        );
      await tx.insert(contactChanges).values({
        userId,
        kind,
        newValue,
        codeHash: hashToken(code),
        codeExpiresAt: expiresAt,
        codeSentAt: now,
      });
      await enqueueEvent(tx, IdentityEvents.contactChangeCodeRequested, {
        userId,
        fullName: user.fullName,
        channel: kind === 'email' ? 'email' : 'sms',
        destination: newValue,
        code,
        expiresAt: expiresAt.toISOString(),
      });
    });

    if (this.deps.exposeSecretsInLogs) {
      this.deps.logger.info(
        { devPreview: { kind, destination: newValue, contactChangeCode: code } },
        'DEV ONLY: contact change code',
      );
    }

    return {
      kind,
      sentTo: mask(kind, newValue),
      expiresAt,
      resendAvailableAt: new Date(now.getTime() + CHANGE_RESEND_MS),
    };
  }

  /** Step 2: the right code makes the change (and marks the new address verified). */
  async verify(userId: string, kind: ContactKind, code: string) {
    const { db, hashToken, account } = this.deps;
    const user = await account.activeUser(userId);
    const pending = await this.latestOpen(userId, kind);
    if (!pending) {
      throw notFound('Ask for a new code to change this', 'no_pending_change');
    }
    if (pending.codeAttempts >= MAX_CHANGE_ATTEMPTS) {
      throw tooManyRequests('Too many wrong codes. Request a new code.', 'too_many_attempts');
    }

    if (pending.codeExpiresAt <= new Date() || !safeEqual(pending.codeHash, hashToken(code))) {
      const [counted] = await db
        .update(contactChanges)
        .set({ codeAttempts: sql`${contactChanges.codeAttempts} + 1` })
        .where(eq(contactChanges.id, pending.id))
        .returning({ attempts: contactChanges.codeAttempts });
      throw new AppError(400, 'code_invalid', 'That code is invalid or has expired', undefined, {
        attemptsRemaining: Math.max(
          MAX_CHANGE_ATTEMPTS - (counted?.attempts ?? MAX_CHANGE_ATTEMPTS),
          0,
        ),
      });
    }

    const now = new Date();
    const oldValue = kind === 'email' ? user.email : user.phone;
    try {
      await db.transaction(async (tx) => {
        await tx
          .update(contactChanges)
          .set({ closedAt: now })
          .where(eq(contactChanges.id, pending.id));
        await tx
          .update(users)
          .set(
            kind === 'email'
              ? { email: pending.newValue, emailVerifiedAt: now }
              : { phone: pending.newValue, phoneVerifiedAt: now },
          )
          .where(eq(users.id, userId));
        await enqueueEvent(tx, IdentityEvents.contactChanged, {
          userId,
          fullName: user.fullName,
          kind,
          oldValue,
          newValue: pending.newValue,
          changedAt: now.toISOString(),
        });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'users_email_key') || isUniqueViolation(err, 'users_phone_key')) {
        throw taken(kind);
      }
      throw err;
    }

    return account.me(userId);
  }

  private latestOpen(userId: string, kind: ContactKind) {
    return this.deps.db.query.contactChanges.findFirst({
      where: and(
        eq(contactChanges.userId, userId),
        eq(contactChanges.kind, kind),
        isNull(contactChanges.closedAt),
      ),
      orderBy: desc(contactChanges.codeSentAt),
    });
  }
}
