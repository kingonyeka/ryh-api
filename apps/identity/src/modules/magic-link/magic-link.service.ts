import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest, forbidden, tooManyRequests } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { users, type IdentitySchema, type User } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { maskEmail } from '../../shared/fields';
import { secondsUntilResend, type OneTimeTokens } from '../../shared/one-time-tokens';
import { enqueueEvent } from '../../shared/outbox';
import type { IssuedSession, SessionMeta, SessionService } from '../sessions/session.service';

/** From the screens: "It works once and expires in 15 minutes" and "resend in 0:45". */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
export const MAGIC_LINK_RESEND_MS = 45 * 1000;

export interface MagicLinkDeps {
  db: NodePgDatabase<IdentitySchema>;
  tokens: OneTimeTokens;
  sessions: SessionService;
  logger: Logger;
  /** The client app; the email links to `${appUrl}/auth/sign-in-link?token=…`. */
  appUrl: string;
  exposeSecretsInLogs: boolean;
}

const linkInvalid = () =>
  badRequest(
    'This sign-in link has expired or was already used. Request a new one.',
    undefined,
    'link_invalid_or_expired',
  );

/** Passwordless log-in: "Email me a sign-in link" → click the link → dashboard. */
export class MagicLinkService {
  constructor(private readonly deps: MagicLinkDeps) {}

  async request(email: string, persistent: boolean) {
    const { db, tokens } = this.deps;
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (!user) {
      throw new AppError(404, 'account_not_found', "We couldn't find that account", undefined, {
        maskedEmail: maskEmail(email),
      });
    }
    if (user.status !== 'active') {
      throw forbidden('This account is disabled. Contact support.', 'account_disabled');
    }

    const wait = secondsUntilResend(
      await tokens.lastIssuedAt(user.id, 'magic_link'),
      MAGIC_LINK_RESEND_MS,
    );
    if (wait > 0) {
      throw tooManyRequests('Please wait before requesting another link.', 'resend_too_soon', {
        retryAfterSeconds: wait,
      });
    }

    const { row } = await db.transaction(async (tx) => {
      const issued = await tokens.issue(tx, {
        userId: user.id,
        purpose: 'magic_link',
        ttlMs: MAGIC_LINK_TTL_MS,
        persistentSession: persistent,
      });
      const link = `${this.deps.appUrl}/auth/sign-in-link?token=${issued.token}`;
      await enqueueEvent(tx, IdentityEvents.magicLinkRequested, {
        userId: user.id,
        fullName: user.fullName,
        email: user.email,
        link,
        expiresAt: issued.row.expiresAt.toISOString(),
      });
      if (this.deps.exposeSecretsInLogs) {
        this.deps.logger.info(
          { devPreview: { email: user.email, link } },
          'DEV ONLY: sign-in link',
        );
      }
      return issued;
    });

    return {
      email: user.email,
      expiresAt: row.expiresAt,
      resendAvailableAt: new Date(row.createdAt.getTime() + MAGIC_LINK_RESEND_MS),
    };
  }

  /** Clicking the link: signs the member in, once. */
  async verify(
    token: string,
    meta: Omit<SessionMeta, 'persistent'>,
  ): Promise<{
    user: User;
    session: IssuedSession;
  }> {
    const { db, tokens, sessions } = this.deps;
    const used = await tokens.consume(db, token, 'magic_link');
    if (!used) throw linkInvalid();

    const user = await db.query.users.findFirst({ where: eq(users.id, used.userId) });
    if (!user || user.status !== 'active') throw linkInvalid();

    const session = await sessions.start(user, { ...meta, persistent: used.persistentSession });
    return { user, session };
  }
}
