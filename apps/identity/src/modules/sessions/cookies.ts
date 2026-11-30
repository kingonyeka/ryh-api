import type { Request, Response } from 'express';
import type { IssuedSession } from './session.service';

export const REFRESH_COOKIE = 'ryh_refresh';
/** The cookie is only sent to the auth endpoints that need it, nowhere else. */
const REFRESH_COOKIE_PATH = '/v1/auth';

export interface CookieSettings {
  /** HTTPS only. Must be true everywhere except plain-http local development. */
  secure: boolean;
  /**
   * lax: frontend and API on the same site (e.g. app.x.com and api.x.com). Recommended.
   * none: different sites (e.g. two *.onrender.com addresses); requires secure.
   */
  sameSite: 'lax' | 'strict' | 'none';
}

/**
 * The refresh token lives in an httpOnly cookie, so JavaScript (and any XSS) can't read it.
 * Without "Keep me logged in" it has no expiry, so the browser deletes it when it closes.
 */
export function setRefreshCookie(res: Response, session: IssuedSession, settings: CookieSettings) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure: settings.secure,
    sameSite: settings.sameSite,
    path: REFRESH_COOKIE_PATH,
    ...(session.persistent ? { expires: session.sessionExpiresAt } : {}),
  });
}

export function clearRefreshCookie(res: Response, settings: CookieSettings) {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: settings.secure,
    sameSite: settings.sameSite,
    path: REFRESH_COOKIE_PATH,
  });
}

/** Reads the refresh cookie without an extra library. */
export function readRefreshCookie(req: Request): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === REFRESH_COOKIE) {
      const value = rest.join('=');
      return value ? decodeURIComponent(value) : undefined;
    }
  }
  return undefined;
}
