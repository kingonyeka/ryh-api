import { Router, type RequestHandler } from 'express';
import { forbidden, unauthorized } from '@ryh/http';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
  type CookieSettings,
} from './cookies';
import type { SessionService } from './session.service';

/**
 * Cookie-authenticated endpoints are a CSRF target, so a browser request from a site we don't
 * trust is refused. (Requests without an Origin header, e.g. from servers or tests, pass.)
 */
export function requireTrustedOrigin(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    const origin = req.header('origin');
    if (origin && !allowed.has(origin)) throw forbidden('Origin not allowed', 'origin_not_allowed');
    next();
  };
}

export function sessionRouter(
  sessions: SessionService,
  cookies: CookieSettings,
  allowedOrigins: readonly string[],
): Router {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(allowedOrigins);

  /** POST /v1/auth/refresh — new access token from the refresh cookie (cookie is rotated). */
  router.post('/v1/auth/refresh', trustedOrigin, async (req, res) => {
    const refreshToken = readRefreshCookie(req);
    if (!refreshToken)
      throw unauthorized('Your session has ended. Log in again.', 'session_expired');

    try {
      const session = await sessions.refresh(refreshToken);
      setRefreshCookie(res, session, cookies);
      res.json({
        accessToken: session.accessToken,
        accessTokenExpiresAt: session.accessTokenExpiresAt,
      });
    } catch (err) {
      clearRefreshCookie(res, cookies);
      throw err;
    }
  });

  /** POST /v1/auth/logout — ends this device's session and clears the cookie. */
  router.post('/v1/auth/logout', trustedOrigin, async (req, res) => {
    const refreshToken = readRefreshCookie(req);
    if (refreshToken) await sessions.revoke(refreshToken);
    clearRefreshCookie(res, cookies);
    res.status(204).end();
  });

  return router;
}
