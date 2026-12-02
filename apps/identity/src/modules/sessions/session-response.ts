import type { Response } from 'express';
import type { User } from '../../db/schema';
import { toPublicUser, type PhotoUrl } from '../account/public-user';
import { setRefreshCookie, type CookieSettings } from './cookies';
import type { IssuedSession } from './session.service';

/**
 * The response every sign-in path returns (sign-up, password, link, Google, Apple):
 * the access token and user in the body, the refresh token in an httpOnly cookie.
 */
export function sendSession(
  res: Response,
  status: 200 | 201,
  session: IssuedSession,
  user: User,
  cookies: CookieSettings,
  extra: Record<string, unknown> = {},
) {
  setRefreshCookie(res, session, cookies);
  res.status(status).json({
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt,
    user: toPublicUser(user, res.app.locals.photoUrl as PhotoUrl | undefined),
    ...extra,
  });
}
