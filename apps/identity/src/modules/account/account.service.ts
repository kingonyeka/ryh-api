import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { unauthorized } from '@ryh/http';
import {
  passwordCredentials,
  userProfiles,
  users,
  type IdentitySchema,
  type User,
  type UserProfile,
} from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import type { FileStorage } from '../../storage/file-storage';
import { toPublicUser } from './public-user';
import type { UpdateProfileInput } from './account.schemas';

const signInAgain = () => unauthorized('Sign in to continue', 'token_invalid');

/** Profile & settings → Profile tab: the member's details, name, time zone, address and contact. */
export class AccountService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly storage: FileStorage,
  ) {}

  /** Everything the Profile and Security tabs show. */
  async me(userId: string) {
    const user = await this.activeUser(userId);
    const [credential, profile] = await Promise.all([
      this.db.query.passwordCredentials.findFirst({
        where: eq(passwordCredentials.userId, userId),
        columns: { passwordChangedAt: true },
      }),
      this.db.query.userProfiles.findFirst({ where: eq(userProfiles.userId, userId) }),
    ]);

    return {
      ...toPublicUser(user, (key) => this.storage.publicUrl(key)),
      hasPassword: credential !== undefined,
      /** "Last changed 3 months ago"; null when there is no password. */
      passwordChangedAt: credential?.passwordChangedAt ?? null,
      address: toAddress(profile),
      emergencyContact: toEmergencyContact(profile),
    };
  }

  async updateProfile(userId: string, input: UpdateProfileInput) {
    const user = await this.activeUser(userId);

    await this.db.transaction(async (tx) => {
      const userChanges: Partial<User> = {};
      if (input.firstName !== undefined || input.lastName !== undefined) {
        const current = toPublicUser(user);
        const firstName = input.firstName ?? current.firstName;
        const lastName = input.lastName ?? current.lastName;
        Object.assign(userChanges, {
          firstName,
          lastName,
          fullName: `${firstName} ${lastName}`.trim(),
        });
      }
      if (input.timeZone !== undefined) userChanges.timeZone = input.timeZone;
      if (Object.keys(userChanges).length > 0) {
        await tx.update(users).set(userChanges).where(eq(users.id, userId));
      }

      const profileChanges: Partial<UserProfile> = {};
      if (input.address !== undefined) {
        const a = input.address;
        Object.assign(profileChanges, {
          addressLine1: a?.line1 ?? null,
          addressLine2: a?.line2 ?? null,
          city: a?.city ?? null,
          region: a?.region ?? null,
          postalCode: a?.postalCode ?? null,
          country: a?.country ?? null,
        });
      }
      if (input.emergencyContact !== undefined) {
        const c = input.emergencyContact;
        Object.assign(profileChanges, {
          emergencyContactName: c?.name ?? null,
          emergencyContactRelationship: c?.relationship ?? null,
          emergencyContactPhone: c?.phone ?? null,
        });
      }
      if (Object.keys(profileChanges).length > 0) {
        await tx
          .insert(userProfiles)
          .values({ userId, ...profileChanges })
          .onConflictDoUpdate({ target: userProfiles.userId, set: profileChanges });
      }

      await this.announce(tx, userId, Object.keys(input));
    });

    return this.me(userId);
  }

  /** Tells other services (consultation, comms) that the member's details changed. */
  async announce(db: Db, userId: string, changed: string[]) {
    const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) return;
    const publicUser = toPublicUser(user, (key) => this.storage.publicUrl(key));
    await enqueueEvent(db, IdentityEvents.userUpdated, {
      userId,
      changed,
      fullName: publicUser.fullName,
      firstName: publicUser.firstName,
      lastName: publicUser.lastName,
      avatarUrl: publicUser.avatarUrl,
      timeZone: publicUser.timeZone,
    });
  }

  async activeUser(userId: string): Promise<User> {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user || user.status !== 'active') throw signInAgain();
    return user;
  }
}

export function toAddress(profile: UserProfile | undefined) {
  if (!profile) return null;
  const address = {
    line1: profile.addressLine1,
    line2: profile.addressLine2,
    city: profile.city,
    region: profile.region,
    postalCode: profile.postalCode,
    country: profile.country,
  };
  return Object.values(address).some(Boolean) ? address : null;
}

export function toEmergencyContact(profile: UserProfile | undefined) {
  if (!profile?.emergencyContactName) return null;
  return {
    name: profile.emergencyContactName,
    relationship: profile.emergencyContactRelationship,
    phone: profile.emergencyContactPhone,
  };
}
