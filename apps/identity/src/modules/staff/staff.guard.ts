import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Request, RequestHandler, Response } from 'express';
import { authenticate, getPrincipal, type TokenVerifier } from '@ryh/auth';
import { forbidden, unauthorized } from '@ryh/http';
import { staffMembers, type IdentitySchema } from '../../db/schema';
import type { Actor } from './staff-admin.service';
import { loadStaffAccess } from './staff-session.service';

/**
 * For every staff route in identity: a valid staff token, from someone still active. Their
 * permissions are re-read from the database, so a role change or deactivation applies at once
 * here (other services rely on the token, which lasts at most 15 minutes).
 */
export function staffGuard(
  verifier: TokenVerifier,
  db: NodePgDatabase<IdentitySchema>,
): RequestHandler[] {
  const check: RequestHandler = async (req, res, next) => {
    const principal = getPrincipal(req);
    if (principal.type !== 'staff') throw forbidden('Staff only', 'staff_only');
    const staff = await db.query.staffMembers.findFirst({
      where: eq(staffMembers.id, principal.id),
    });
    if (!staff || staff.status !== 'active') {
      throw unauthorized('Your session has ended. Log in again.', 'session_expired');
    }
    const { permissions } = await loadStaffAccess(db, staff.id);
    req.auth = { ...principal, permissions: new Set(permissions) };
    const actor: Actor = {
      id: staff.id,
      fullName: staff.fullName,
      permissions: req.auth.permissions,
    };
    res.locals.actor = actor;
    next();
  };
  return [authenticate(verifier), check];
}

/** The signed-in staff member, for handlers behind staffGuard(). */
export const getActor = (_req: Request, res: Response): Actor => res.locals.actor as Actor;
