import { and, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { notFound } from '@ryh/http';
import {
  oauthAccounts,
  passwordCredentials,
  userProfiles,
  users,
  type IdentitySchema,
  type User,
} from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import type { FileStorage } from '../../storage/file-storage';
import { toAddress, toEmergencyContact } from '../account/account.service';
import { toPublicUser } from '../account/public-user';
import type { SessionService } from '../sessions/session.service';
import type { Actor } from './staff-admin.service';

export interface MemberListQuery {
  q?: string | undefined;
  status?: User['status'] | undefined;
  limit: number;
  offset: number;
}

/** Admin app → Members: find a member, see their details, disable or re-enable the account. */
export class MemberAdminService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly sessions: SessionService,
    private readonly storage: FileStorage,
  ) {}

  private view(user: User) {
    return {
      ...toPublicUser(user, (key) => this.storage.publicUrl(key)),
      status: user.status,
    };
  }

  /** Newest first. `q` matches name, email or phone. */
  async list(query: MemberListQuery) {
    const filters: (SQL | undefined)[] = [];
    if (query.status) filters.push(eq(users.status, query.status));
    if (query.q) {
      const like = `%${query.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      filters.push(
        or(ilike(users.fullName, like), ilike(users.email, like), ilike(users.phone, like)),
      );
    }
    const where = and(...filters);
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ value: count() }).from(users).where(where),
    ]);
    return { members: rows.map((user) => this.view(user)), total: total?.value ?? 0 };
  }

  async get(userId: string) {
    const user = await this.find(userId);
    const [profile, credential, providers] = await Promise.all([
      this.db.query.userProfiles.findFirst({ where: eq(userProfiles.userId, userId) }),
      this.db.query.passwordCredentials.findFirst({
        where: eq(passwordCredentials.userId, userId),
        columns: { passwordChangedAt: true },
      }),
      this.db
        .select({ provider: oauthAccounts.provider })
        .from(oauthAccounts)
        .where(eq(oauthAccounts.userId, userId)),
    ]);
    return {
      ...this.view(user),
      address: toAddress(profile),
      emergencyContact: toEmergencyContact(profile),
      /** How they can sign in: password, google, apple. */
      signInMethods: [...(credential ? ['password'] : []), ...providers.map((row) => row.provider)],
      updatedAt: user.updatedAt,
    };
  }

  /** Blocks sign-in and signs them out of every device. */
  async disable(actor: Actor, userId: string, reason?: string) {
    await this.find(userId);
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'disabled' }).where(eq(users.id, userId));
      await this.sessions.revokeAll(userId, tx);
      await enqueueEvent(tx, IdentityEvents.userDisabled, {
        userId,
        byStaffId: actor.id,
        ...(reason ? { reason } : {}),
      });
    });
    return this.get(userId);
  }

  async enable(actor: Actor, userId: string) {
    await this.find(userId);
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'active' }).where(eq(users.id, userId));
      await enqueueEvent(tx, IdentityEvents.userEnabled, { userId, byStaffId: actor.id });
    });
    return this.get(userId);
  }

  private async find(userId: string): Promise<User> {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw notFound('Member not found', 'member_not_found');
    return user;
  }
}
