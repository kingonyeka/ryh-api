import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest, notFound, tooManyRequests } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  oneTimeTokens,
  passwordCredentials,
  signInChallenges,
  users,
  type IdentitySchema,
  type User,
} from '../../db/schema';
import { randomCode, safeEqual, type TokenHasher } from '../../shared/crypto';
import { IdentityEvents } from '../../shared/events';
import { maskEmail, maskPhone } from '../../shared/fields';
import type { OneTimeTokens } from '../../shared/one-time-tokens';
import { enqueueEvent } from '../../shared/outbox';
import { hashPassword } from '../../shared/password';
import type { IssuedSession, SessionMeta, SessionService } from '../sessions/session.service';

export const CODE_TTL_MS = 10 * 60 * 1000;
/** "Resend code in 0:30". */
export const CODE_RESEND_MS = 30 * 1000;
export const MAX_CODE_ATTEMPTS = 5;

export interface SignInLinkDeps {
  db: NodePgDatabase<IdentitySchema>;
  tokens: OneTimeTokens;
  sessions: SessionService;
  hashToken: TokenHasher;
  logger: Logger;
  exposeSecretsInLogs: boolean;
}

type Channel = 'sms' | 'email';

const challengeNotFound = () =>
  notFound('This sign-in has expired. Open the link from your email again.', 'challenge_not_found');

/**
 * The "You're booked" link: open it → a 6-digit code goes to the phone (or email) → enter it
 * (and optionally set a password) → signed in for 30 days. The link alone is not enough, so a
 * forwarded email can't be used to get in.
 */
export class SignInLinkService {
  constructor(private readonly deps: SignInLinkDeps) {}

  private async userOf(id: string) {
    const user = await this.deps.db.query.users.findFirst({ where: eq(users.id, id) });
    if (!user || user.status !== 'active') {
      throw new AppError(
        403,
        'account_disabled',
        'This account is disabled. Contact support.',
        undefined,
      );
    }
    return user;
  }

  private destination(user: User, channel: Channel) {
    return channel === 'sms' ? maskPhone(user.phone!) : maskEmail(user.email);
  }

  private async send(
    challengeId: string | undefined,
    user: User,
    tokenId: string,
    channel: Channel,
  ) {
    const { db, hashToken } = this.deps;
    const code = randomCode();
    const now = new Date();
    return db.transaction(async (tx) => {
      // A new code replaces the old one ("Your old code no longer works").
      const values = {
        codeHash: hashToken(code),
        channel,
        attempts: 0,
        codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
        lastSentAt: now,
      };
      const [row] = challengeId
        ? await tx
            .update(signInChallenges)
            .set(values)
            .where(eq(signInChallenges.id, challengeId))
            .returning()
        : await tx
            .insert(signInChallenges)
            .values({ userId: user.id, tokenId, ...values })
            .returning();
      if (!row) throw challengeNotFound();
      await enqueueEvent(tx, IdentityEvents.signInCodeRequested, {
        userId: user.id,
        fullName: user.fullName,
        channel,
        email: channel === 'email' ? user.email : null,
        phone: channel === 'sms' ? user.phone : null,
        code,
        expiresAt: row.codeExpiresAt.toISOString(),
      });
      if (this.deps.exposeSecretsInLogs) {
        this.deps.logger.info(
          { devPreview: { email: user.email, channel, signInCode: code } },
          'DEV ONLY: sign-in code',
        );
      }
      return row;
    });
  }

  private view(user: User, row: typeof signInChallenges.$inferSelect) {
    return {
      challengeId: row.id,
      channel: row.channel,
      destination: this.destination(user, row.channel),
      /** Which "Send to … instead" links to show. */
      channels: { sms: Boolean(user.phone), email: true },
      codeExpiresAt: row.codeExpiresAt,
      resendAvailableAt: new Date(row.lastSentAt.getTime() + CODE_RESEND_MS),
      firstName: user.fullName.split(' ')[0],
    };
  }

  /**
   * Opening the link. Checks it (without using it up) and sends the code, by SMS when there's a
   * phone, otherwise email. Opening it again within 30 seconds doesn't send another code.
   */
  async start(token: string) {
    const found = await this.deps.tokens.find(token, 'guest_sign_in');
    if (!found || found.consumedAt || found.expiresAt <= new Date()) {
      const user = found
        ? await this.deps.db.query.users.findFirst({ where: eq(users.id, found.userId) })
        : undefined;
      throw new AppError(
        410,
        'link_expired',
        'This link has expired or was already used',
        undefined,
        {
          ...(user ? { maskedEmail: maskEmail(user.email) } : {}),
        },
      );
    }
    const user = await this.userOf(found.userId);
    const open = await this.deps.db.query.signInChallenges.findFirst({
      where: and(
        eq(signInChallenges.tokenId, found.id),
        isNull(signInChallenges.consumedAt),
        gt(signInChallenges.codeExpiresAt, new Date()),
      ),
      orderBy: desc(signInChallenges.createdAt),
    });
    if (open && Date.now() - open.lastSentAt.getTime() < CODE_RESEND_MS) {
      return this.view(user, open);
    }
    const row = await this.send(open?.id, user, found.id, user.phone ? 'sms' : 'email');
    return this.view(user, row);
  }

  /** "Resend code", "Send to email instead", "Text me instead". */
  async resend(challengeId: string, channel?: Channel) {
    const row = await this.deps.db.query.signInChallenges.findFirst({
      where: eq(signInChallenges.id, challengeId),
    });
    if (!row || row.consumedAt) throw challengeNotFound();
    const token = await this.deps.db.query.oneTimeTokens.findFirst({
      where: eq(oneTimeTokens.id, row.tokenId),
    });
    if (!token || token.consumedAt || token.expiresAt <= new Date()) {
      throw new AppError(
        410,
        'link_expired',
        'This link has expired or was already used',
        undefined,
      );
    }
    const user = await this.userOf(row.userId);
    const target = channel ?? row.channel;
    if (target === 'sms' && !user.phone) {
      throw badRequest('There is no mobile number on this account', undefined, 'no_phone');
    }
    const wait = row.lastSentAt.getTime() + CODE_RESEND_MS - Date.now();
    if (target === row.channel && wait > 0) {
      throw tooManyRequests('Please wait before requesting another code.', 'resend_too_soon', {
        retryAfterSeconds: Math.ceil(wait / 1000),
      });
    }
    return this.view(user, await this.send(row.id, user, row.tokenId, target));
  }

  /**
   * "Confirm & continue": the right code signs them in (once). With a password, "Save password
   * & continue" also sets it. The phone (or email) the code went to is now verified.
   */
  async confirm(
    input: {
      challengeId: string;
      code: string;
      password?: string | undefined;
      rememberMe: boolean;
    },
    meta: Omit<SessionMeta, 'persistent'>,
  ): Promise<{ user: User; session: IssuedSession; passwordSet: boolean }> {
    const { db, hashToken, sessions } = this.deps;
    const row = await db.query.signInChallenges.findFirst({
      where: eq(signInChallenges.id, input.challengeId),
    });
    if (!row || row.consumedAt) throw challengeNotFound();
    if (row.attempts >= MAX_CODE_ATTEMPTS) {
      throw tooManyRequests('Too many wrong codes. Request a new code.', 'too_many_attempts');
    }
    if (row.codeExpiresAt <= new Date() || !safeEqual(row.codeHash, hashToken(input.code))) {
      const [counted] = await db
        .update(signInChallenges)
        .set({ attempts: row.attempts + 1 })
        .where(eq(signInChallenges.id, row.id))
        .returning({ attempts: signInChallenges.attempts });
      throw new AppError(400, 'code_invalid', 'Code not recognized', undefined, {
        attemptsRemaining: Math.max(
          MAX_CODE_ATTEMPTS - (counted?.attempts ?? MAX_CODE_ATTEMPTS),
          0,
        ),
      });
    }
    const user = await this.userOf(row.userId);
    if (input.password) {
      const lowered = input.password.toLowerCase();
      const localPart = user.email.split('@')[0]!.toLowerCase();
      if (lowered.includes(user.email) || (localPart.length >= 4 && lowered.includes(localPart))) {
        throw badRequest(
          "Don't use your email in your password",
          undefined,
          'password_contains_email',
        );
      }
    }
    const passwordHash = input.password ? await hashPassword(input.password) : undefined;

    const session = await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(signInChallenges)
        .set({ consumedAt: new Date() })
        .where(and(eq(signInChallenges.id, row.id), isNull(signInChallenges.consumedAt)))
        .returning();
      if (!claimed) throw challengeNotFound();
      const token = await tx.query.oneTimeTokens.findFirst({
        where: eq(oneTimeTokens.id, row.tokenId),
      });
      if (!token || token.consumedAt || token.expiresAt <= new Date()) {
        throw new AppError(
          410,
          'link_expired',
          'This link has expired or was already used',
          undefined,
        );
      }
      await tx
        .update(oneTimeTokens)
        .set({ consumedAt: new Date() })
        .where(eq(oneTimeTokens.id, token.id));
      await tx
        .update(users)
        .set(
          row.channel === 'sms' ? { phoneVerifiedAt: new Date() } : { emailVerifiedAt: new Date() },
        )
        .where(eq(users.id, user.id));
      if (passwordHash) {
        const had = await tx.query.passwordCredentials.findFirst({
          where: eq(passwordCredentials.userId, user.id),
          columns: { userId: true },
        });
        const now = new Date();
        await tx
          .insert(passwordCredentials)
          .values({ userId: user.id, passwordHash, passwordChangedAt: now })
          .onConflictDoUpdate({
            target: passwordCredentials.userId,
            set: { passwordHash, passwordChangedAt: now, failedAttempts: 0 },
          });
        // Replacing an existing password: "Your password was changed" (a first one isn't news).
        if (had) {
          await enqueueEvent(tx, IdentityEvents.passwordChanged, {
            userId: user.id,
            fullName: user.fullName,
            email: user.email,
            changedAt: now.toISOString(),
          });
        }
      }
      return sessions.start(user, { ...meta, persistent: input.rememberMe }, tx);
    });
    const fresh = await db.query.users.findFirst({ where: eq(users.id, user.id) });
    return { user: fresh!, session, passwordSet: Boolean(passwordHash) };
  }
}
