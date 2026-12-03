import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Request, Response } from 'express';
import { expandPermissions, type Permission, type TokenSigner } from '@ryh/auth';
import { unauthorized } from '@ryh/http';
import {
  roles,
  staffMembers,
  staffRoles,
  staffSessions,
  type IdentitySchema,
  type Role,
} from '../../db/schema';
import { randomToken, type TokenHasher } from '../../shared/crypto';
import type { Db } from '../../shared/outbox';
import type { CookieSettings } from '../sessions/cookies';

/** Staff sessions last a working day at most, and the cookie ends when the browser closes. */
export const STAFF_SESSION_MS = 12 * 60 * 60 * 1000;

export const STAFF_REFRESH_COOKIE = 'ryh_staff_refresh';
/** Sent only to the staff auth endpoints. Separate from the member cookie, so both can coexist. */
const STAFF_COOKIE_PATH = '/v1/staff/auth';

export interface StaffSessionMeta {
  userAgent?: string | undefined;
  ipAddress?: string | undefined;
}

export interface IssuedStaffSession {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  sessionExpiresAt: Date;
}

const sessionExpired = () =>
  unauthorized('Your session has ended. Log in again.', 'session_expired');

/** A staff member's roles, and the permissions they add up to. */
export async function loadStaffAccess(
  db: Pick<NodePgDatabase<IdentitySchema>, 'select'>,
  staffId: string,
): Promise<{ roles: Role[]; permissions: Permission[] }> {
  const rows = await db
    .select({ role: roles })
    .from(staffRoles)
    .innerJoin(roles, eq(staffRoles.roleId, roles.id))
    .where(eq(staffRoles.staffId, staffId));
  const assigned = rows.map((row) => row.role).sort((a, b) => a.name.localeCompare(b.name));
  return {
    roles: assigned,
    permissions: expandPermissions(assigned.flatMap((r) => r.permissions)),
  };
}

/**
 * Admin-app sessions. Like member sessions (refresh token in an httpOnly cookie, rotated on
 * every use, reuse = theft), but the access token says `typ: "staff"` and carries the
 * permissions from the staff member's roles, re-read on every refresh.
 */
export class StaffSessionService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly signer: TokenSigner,
    private readonly hashToken: TokenHasher,
  ) {}

  async start(staffId: string, meta: StaffSessionMeta, db: Db = this.db) {
    const refreshToken = randomToken();
    const sessionExpiresAt = new Date(Date.now() + STAFF_SESSION_MS);
    const [session] = await db
      .insert(staffSessions)
      .values({
        staffId,
        refreshTokenHash: this.hashToken(refreshToken),
        userAgent: meta.userAgent?.slice(0, 512),
        ipAddress: meta.ipAddress,
        expiresAt: sessionExpiresAt,
      })
      .returning({ id: staffSessions.id });
    await db
      .update(staffMembers)
      .set({ lastLoginAt: new Date() })
      .where(eq(staffMembers.id, staffId));
    return this.issue(staffId, session!.id, refreshToken, sessionExpiresAt, db);
  }

  async refresh(refreshToken: string): Promise<IssuedStaffSession> {
    const tokenHash = this.hashToken(refreshToken);
    const current = await this.db.query.staffSessions.findFirst({
      where: eq(staffSessions.refreshTokenHash, tokenHash),
    });
    if (!current) {
      await this.db
        .update(staffSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(staffSessions.previousRefreshTokenHash, tokenHash),
            isNull(staffSessions.revokedAt),
          ),
        );
      throw sessionExpired();
    }
    if (current.revokedAt || current.expiresAt <= new Date()) throw sessionExpired();

    const staff = await this.db.query.staffMembers.findFirst({
      where: eq(staffMembers.id, current.staffId),
    });
    if (!staff || staff.status !== 'active') throw sessionExpired();

    const nextToken = randomToken();
    const rotated = await this.db
      .update(staffSessions)
      .set({
        refreshTokenHash: this.hashToken(nextToken),
        previousRefreshTokenHash: tokenHash,
        lastUsedAt: new Date(),
      })
      .where(and(eq(staffSessions.id, current.id), eq(staffSessions.refreshTokenHash, tokenHash)))
      .returning({ id: staffSessions.id });
    if (rotated.length === 0) throw sessionExpired();
    return this.issue(staff.id, current.id, nextToken, current.expiresAt);
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.db
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(staffSessions.refreshTokenHash, this.hashToken(refreshToken)),
          isNull(staffSessions.revokedAt),
        ),
      );
  }

  /** Signs a staff member out everywhere, optionally keeping the current session. */
  async revokeAll(staffIds: string | string[], db: Db = this.db, keepSessionId?: string) {
    const ids = Array.isArray(staffIds) ? staffIds : [staffIds];
    if (ids.length === 0) return;
    await db
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          inArray(staffSessions.staffId, ids),
          isNull(staffSessions.revokedAt),
          keepSessionId ? ne(staffSessions.id, keepSessionId) : undefined,
        ),
      );
  }

  private async issue(
    staffId: string,
    sessionId: string,
    refreshToken: string,
    sessionExpiresAt: Date,
    db: Pick<NodePgDatabase<IdentitySchema>, 'select'> = this.db,
  ): Promise<IssuedStaffSession> {
    const { permissions } = await loadStaffAccess(db, staffId);
    const { token, expiresAt } = this.signer.sign({
      id: staffId,
      type: 'staff',
      sessionId,
      permissions,
    });
    return { accessToken: token, accessTokenExpiresAt: expiresAt, refreshToken, sessionExpiresAt };
  }
}

/** The refresh cookie for the admin app: httpOnly, ends with the browser. */
export function setStaffCookie(res: Response, refreshToken: string, settings: CookieSettings) {
  res.cookie(STAFF_REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    secure: settings.secure,
    sameSite: settings.sameSite,
    path: STAFF_COOKIE_PATH,
  });
}

export function clearStaffCookie(res: Response, settings: CookieSettings) {
  res.clearCookie(STAFF_REFRESH_COOKIE, {
    httpOnly: true,
    secure: settings.secure,
    sameSite: settings.sameSite,
    path: STAFF_COOKIE_PATH,
  });
}

export function readStaffCookie(req: Request): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === STAFF_REFRESH_COOKIE) {
      const value = rest.join('=');
      return value ? decodeURIComponent(value) : undefined;
    }
  }
  return undefined;
}
