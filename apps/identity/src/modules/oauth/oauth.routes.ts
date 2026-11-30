import { Router, type Request, type Response } from 'express';
import { parse } from '@ryh/http';
import type { CookieSettings } from '../sessions/cookies';
import { sendSession } from '../sessions/session-response';
import { appleSignInSchema, googleSignInSchema } from './oauth.schemas';
import type { OAuthResult, OAuthService } from './oauth.service';

export function oauthRouter(oauth: OAuthService, cookies: CookieSettings): Router {
  const router = Router();

  const meta = (req: Request, rememberMe: boolean) => ({
    persistent: rememberMe,
    userAgent: req.header('user-agent'),
    ipAddress: req.ip,
  });

  /** 201 + isNewUser: true → show "You're all set"; 200 → straight to the dashboard. */
  const respond = (res: Response, { user, session, isNewUser }: OAuthResult) =>
    sendSession(res, isNewUser ? 201 : 200, session, user, cookies, { isNewUser });

  /** POST /v1/auth/google — "Continue with Google" / "Sign up with Google". */
  router.post('/v1/auth/google', async (req, res) => {
    const { idToken, nonce, rememberMe } = parse(googleSignInSchema, req.body);
    respond(res, await oauth.signIn('google', { idToken, nonce }, meta(req, rememberMe)));
  });

  /** POST /v1/auth/apple — "Continue with Apple" / "Sign up with Apple". */
  router.post('/v1/auth/apple', async (req, res) => {
    const { idToken, nonce, rememberMe, fullName } = parse(appleSignInSchema, req.body);
    respond(res, await oauth.signIn('apple', { idToken, nonce, fullName }, meta(req, rememberMe)));
  });

  return router;
}
