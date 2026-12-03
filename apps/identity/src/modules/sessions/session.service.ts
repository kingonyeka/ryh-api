import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { TokenSigner } from '@ryh/auth';
import { unauthorized } from '@ryh/http';
import { sessions, users, type IdentitySchema, type User } from '../../db/schema';
import { randomToken, type TokenHasher } from '../../shared/crypto';
import type { Db } from '../../shared/outbox';

/** "Keep me logged in" ticked: 30 days. Not ticked: the cookie ends with the browser, and the
 * server-side session ends after 12 hours at most. */
export const PERSISTENT_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const BROWSER_SESSION_MS = 12 * 60 * 60 * 1000;

/** What a signed-in member may do. Staff get their permissions from roles (added later). */
export const CLIENT_PERMISSIONS = ['account:read', 'account:write'] as const;

export interface SessionMeta {
  persistent: boolean;
  userAgent?: string | undefined;
  ipAddress?: string | undefined;
}

export interface IssuedSession {
  accessToken: string;
  accessTokenExpiresAt: Date;
  /** Goes into the httpOnly cookie only; never into a response body. */
  refreshToken: string;
  sessionExpiresAt: Date;
  persistent: boolean;
}

const sessionExpired = () =>
  unauthorized('Your session has ended. Log in again.', 'session_expired');

/**
 * Sessions: one per signed-in device. The short-lived access token proves who you are to every
 * service; the long-lived refresh token (in a cookie) gets new access tokens and is replaced
 * on every use, so a stolen old one is detected.
 */
export class SessionService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly signer: TokenSigner,
    private readonly hashToken: TokenHasher,
  ) {}

  /** Signs a user in. Pass a transaction to make it part of a larger change (e.g. sign-up). */
  async start(
    user: Pick<User, 'id' | 'email' | 'fullName'>,
    meta: SessionMeta,
    db: Db = this.db,
  ): Promise<IssuedSession> {
    const refreshToken = randomToken();
    const sessionExpiresAt = new Date(
      Date.now() + (meta.persistent ? PERSISTENT_SESSION_MS : BROWSER_SESSION_MS),
    );

    const [session] = await db
      .insert(sessions)
      .values({
        userId: user.id,
        refreshTokenHash: this.hashToken(refreshToken),
        persistent: meta.persistent,
        userAgent: meta.userAgent?.slice(0, 512),
        ipAddress: meta.ipAddress,
        expiresAt: sessionExpiresAt,
      })
      .returning({ id: sessions.id });

    return this.issue(user, session!.id, refreshToken, sessionExpiresAt, meta.persistent);
  }

  /** Swaps a refresh token for a new access token and a new refresh token. */
  async refresh(refreshToken: string): Promise<IssuedSession> {
    const tokenHash = this.hashToken(refreshToken);

    const current = await this.db.query.sessions.findFirst({
      where: eq(sessions.refreshTokenHash, tokenHash),
    });

    if (!current) {
      // An old, already-replaced token is being reused: someone may have stolen it.
      // End that session so neither the thief nor the victim can keep using it.
      await this.db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.previousRefreshTokenHash, tokenHash), isNull(sessions.revokedAt)));
      throw sessionExpired();
    }

    if (current.revokedAt || current.expiresAt <= new Date()) throw sessionExpired();

    const user = await this.db.query.users.findFirst({ where: eq(users.id, current.userId) });
    if (!user || user.status !== 'active') throw sessionExpired();

    const nextToken = randomToken();
    // Only succeeds if no other request rotated this token first (two tabs refreshing at once).
    const rotated = await this.db
      .update(sessions)
      .set({
        refreshTokenHash: this.hashToken(nextToken),
        previousRefreshTokenHash: tokenHash,
        lastUsedAt: new Date(),
      })
      .where(and(eq(sessions.id, current.id), eq(sessions.refreshTokenHash, tokenHash)))
      .returning({ id: sessions.id });
    if (rotated.length === 0) throw sessionExpired();

    return this.issue(user, current.id, nextToken, current.expiresAt, current.persistent);
  }

  /** Logs out this device. Unknown or already-ended sessions are ignored. */
  async revoke(refreshToken: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.refreshTokenHash, this.hashToken(refreshToken)),
          isNull(sessions.revokedAt),
        ),
      );
  }

  /** Logs out every device, e.g. after a password reset. */
  async revokeAll(userId: string, db: Db = this.db): Promise<void> {
    await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  }

  private issue(
    user: Pick<User, 'id' | 'email' | 'fullName'>,
    sessionId: string,
    refreshToken: string,
    sessionExpiresAt: Date,
    persistent: boolean,
  ): IssuedSession {
    const { token, expiresAt } = this.signer.sign({
      id: user.id,
      type: 'client',
      sessionId,
      permissions: CLIENT_PERMISSIONS,
      // So other services (e.g. commerce, for payment receipts) know where to send them.
      email: user.email,
      name: user.fullName,
    });
    return {
      accessToken: token,
      accessTokenExpiresAt: expiresAt,
      refreshToken,
      sessionExpiresAt,
      persistent,
    };
  }
}
