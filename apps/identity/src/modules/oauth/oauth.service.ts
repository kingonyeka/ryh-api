import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { isUniqueViolation } from '@ryh/db';
import { AppError, conflict, forbidden } from '@ryh/http';
import { oauthAccounts, users, type IdentitySchema, type User } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import type { IssuedSession, SessionMeta, SessionService } from '../sessions/session.service';
import type { ProviderIdentity, ProviderName, ProviderTokenVerifier } from './provider-tokens';

export interface OAuthSignInInput {
  idToken: string;
  nonce?: string | undefined;
  fullName?: string | undefined;
}

export interface OAuthResult {
  user: User;
  session: IssuedSession;
  /** true when this sign-in created the account (show "You're all set"). */
  isNewUser: boolean;
}

/**
 * Google and Apple sign-in. The same button signs up new members and logs in existing ones:
 *  1. already linked → log in;
 *  2. an account with the same (provider-verified) email exists → link it, then log in;
 *  3. otherwise → create the account, then log in.
 */
export class OAuthService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly sessions: SessionService,
    private readonly verifiers: Partial<Record<ProviderName, ProviderTokenVerifier>>,
  ) {}

  async signIn(
    provider: ProviderName,
    input: OAuthSignInInput,
    meta: SessionMeta,
  ): Promise<OAuthResult> {
    const verify = this.verifiers[provider];
    if (!verify) {
      throw new AppError(
        503,
        'provider_not_configured',
        `${provider === 'google' ? 'Google' : 'Apple'} sign-in isn't available yet.`,
      );
    }
    const identity = await verify(input.idToken, input.nonce);

    const linked = await this.db.query.oauthAccounts.findFirst({
      where: and(
        eq(oauthAccounts.provider, provider),
        eq(oauthAccounts.providerUserId, identity.subject),
      ),
    });
    if (linked) {
      const user = await this.db.query.users.findFirst({ where: eq(users.id, linked.userId) });
      return this.finish(user!, false, meta);
    }

    if (!identity.email || !identity.emailVerified) {
      throw conflict(
        'Your email address could not be verified with this provider. Use another way to sign in.',
        'email_not_verified_by_provider',
      );
    }

    const existing = await this.db.query.users.findFirst({
      where: eq(users.email, identity.email),
    });
    if (existing) {
      await this.link(this.db, existing.id, identity);
      return this.finish(existing, false, meta);
    }

    try {
      const created = await this.db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            fullName: input.fullName ?? identity.name ?? identity.email!.split('@')[0]!,
            email: identity.email!,
            emailVerifiedAt: new Date(),
          })
          .returning();
        await this.link(tx, user!.id, identity);
        await enqueueEvent(tx, IdentityEvents.userRegistered, {
          userId: user!.id,
          fullName: user!.fullName,
          email: user!.email,
          phone: user!.phone,
          via: provider,
        });
        return user!;
      });
      return this.finish(created, true, meta);
    } catch (err) {
      // Two sign-ins for the same new person at the same moment: ask them to try again.
      if (isUniqueViolation(err)) {
        throw conflict('Please try signing in again.', 'sign_in_conflict');
      }
      throw err;
    }
  }

  private async link(
    db: Pick<NodePgDatabase<IdentitySchema>, 'insert'>,
    userId: string,
    identity: ProviderIdentity,
  ) {
    await db
      .insert(oauthAccounts)
      .values({
        userId,
        provider: identity.provider,
        providerUserId: identity.subject,
        email: identity.email,
      })
      .onConflictDoNothing();
  }

  private async finish(user: User, isNewUser: boolean, meta: SessionMeta): Promise<OAuthResult> {
    if (user.status !== 'active') {
      throw forbidden('This account is disabled. Contact support.', 'account_disabled');
    }
    const session = await this.sessions.start(user, meta);
    return { user, session, isNewUser };
  }
}
