import { Router, type Request, type Response } from 'express';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { parse, unauthorized } from '@ryh/http';
import type { IdentitySchema } from '../../db/schema';
import type { CookieSettings } from '../sessions/cookies';
import { requireTrustedOrigin } from '../sessions/session.routes';
import type { StaffAuthService } from './staff-auth.service';
import {
  clearStaffCookie,
  readStaffCookie,
  setStaffCookie,
  type IssuedStaffSession,
  type StaffSessionService,
} from './staff-session.service';
import { describeOneStaff } from './staff-view';
import {
  acceptInviteSchema,
  linkTokenSchema,
  mfaConfirmSchema,
  mfaTokenSchema,
  mfaVerifySchema,
  staffForgotSchema,
  staffLoginSchema,
  staffResetSchema,
} from './staff.schemas';

const meta = (req: Request) => ({ userAgent: req.header('user-agent'), ipAddress: req.ip });

export interface StaffAuthRouterDeps {
  db: NodePgDatabase<IdentitySchema>;
  auth: StaffAuthService;
  sessions: StaffSessionService;
  cookies: CookieSettings;
  allowedOrigins: readonly string[];
}

/**
 * Admin-app sign-in: /v1/staff/auth/*. Separate from the member endpoints (/v1/auth/*), with
 * its own cookie, and always with an authenticator code.
 */
export function staffAuthRouter({
  db,
  auth,
  sessions,
  cookies,
  allowedOrigins,
}: StaffAuthRouterDeps): Router {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(allowedOrigins);

  /** Signed in: access token and staff details in the body, refresh token in the cookie. */
  async function sendSession(
    res: Response,
    staffId: string,
    session: IssuedStaffSession,
    extra: Record<string, unknown> = {},
  ) {
    setStaffCookie(res, session.refreshToken, cookies);
    res.json({
      accessToken: session.accessToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      staff: await describeOneStaff(db, staffId),
      ...extra,
    });
  }

  /** POST /v1/staff/auth/login — email and password. Answers with the 2FA step to do next. */
  router.post('/v1/staff/auth/login', async (req, res) => {
    const { email, password } = parse(staffLoginSchema, req.body);
    res.json(await auth.login(email, password));
  });

  /** POST /v1/staff/auth/mfa/setup — the QR code (otpauthUrl) and the key to type instead. */
  router.post('/v1/staff/auth/mfa/setup', async (req, res) => {
    const { mfaToken } = parse(mfaTokenSchema, req.body);
    res.json(await auth.startSetup(mfaToken));
  });

  /** POST /v1/staff/auth/mfa/setup/confirm — first code from the app: 2FA on, signed in. */
  router.post('/v1/staff/auth/mfa/setup/confirm', async (req, res) => {
    const { mfaToken, code } = parse(mfaConfirmSchema, req.body);
    const { staff, session, recoveryCodes } = await auth.confirmSetup(mfaToken, code, meta(req));
    await sendSession(res, staff.id, session, { recoveryCodes });
  });

  /** POST /v1/staff/auth/mfa/verify — the 6-digit code (or a recovery code): signed in. */
  router.post('/v1/staff/auth/mfa/verify', async (req, res) => {
    const { mfaToken, code, recoveryCode } = parse(mfaVerifySchema, req.body);
    const { staff, session, recoveryCodesRemaining } = await auth.verify(
      mfaToken,
      { code, recoveryCode },
      meta(req),
    );
    await sendSession(
      res,
      staff.id,
      session,
      recoveryCodesRemaining === undefined ? {} : { recoveryCodesRemaining },
    );
  });

  /** POST /v1/staff/auth/refresh — new access token from the staff cookie (rotated). */
  router.post('/v1/staff/auth/refresh', trustedOrigin, async (req, res) => {
    const refreshToken = readStaffCookie(req);
    if (!refreshToken)
      throw unauthorized('Your session has ended. Log in again.', 'session_expired');
    try {
      const session = await sessions.refresh(refreshToken);
      setStaffCookie(res, session.refreshToken, cookies);
      res.json({
        accessToken: session.accessToken,
        accessTokenExpiresAt: session.accessTokenExpiresAt,
      });
    } catch (err) {
      clearStaffCookie(res, cookies);
      throw err;
    }
  });

  /** POST /v1/staff/auth/logout */
  router.post('/v1/staff/auth/logout', trustedOrigin, async (req, res) => {
    const refreshToken = readStaffCookie(req);
    if (refreshToken) await sessions.revoke(refreshToken);
    clearStaffCookie(res, cookies);
    res.status(204).end();
  });

  /** POST /v1/staff/auth/invite/check — before showing "Set up your account". */
  router.post('/v1/staff/auth/invite/check', async (req, res) => {
    const { token } = parse(linkTokenSchema, req.body);
    res.json(await auth.checkInvite(token));
  });

  /** POST /v1/staff/auth/invite/accept — sets the password; next comes the authenticator. */
  router.post('/v1/staff/auth/invite/accept', async (req, res) => {
    const { token, password, fullName } = parse(acceptInviteSchema, req.body);
    res.json(await auth.acceptInvite(token, password, fullName));
  });

  /** POST /v1/staff/auth/password/forgot — always 202. */
  router.post('/v1/staff/auth/password/forgot', async (req, res) => {
    const { email } = parse(staffForgotSchema, req.body);
    res.status(202).json(await auth.requestReset(email));
  });

  router.post('/v1/staff/auth/password/reset/check', async (req, res) => {
    const { token } = parse(linkTokenSchema, req.body);
    res.json(await auth.checkReset(token));
  });

  /** POST /v1/staff/auth/password/reset — new password; every admin session ends. */
  router.post('/v1/staff/auth/password/reset', async (req, res) => {
    const { token, password } = parse(staffResetSchema, req.body);
    await auth.reset(token, password);
    res.json({ passwordUpdated: true });
  });

  return router;
}
