import { Router } from 'express';
import { parse } from '@ryh/http';
import type { CookieSettings } from '../sessions/cookies';
import { sendSession } from '../sessions/session-response';
import { requestMagicLinkSchema, verifyMagicLinkSchema } from './magic-link.schemas';
import type { MagicLinkService } from './magic-link.service';

export function magicLinkRouter(magicLinks: MagicLinkService, cookies: CookieSettings): Router {
  const router = Router();

  /** POST /v1/auth/magic-link — "Email me a sign-in link" / "Resend link". */
  router.post('/v1/auth/magic-link', async (req, res) => {
    const { email, rememberMe } = parse(requestMagicLinkSchema, req.body);
    res.status(202).json(await magicLinks.request(email, rememberMe));
  });

  /** POST /v1/auth/magic-link/verify — the link was clicked; sign in. */
  router.post('/v1/auth/magic-link/verify', async (req, res) => {
    const { token } = parse(verifyMagicLinkSchema, req.body);
    const { user, session } = await magicLinks.verify(token, {
      userAgent: req.header('user-agent'),
      ipAddress: req.ip,
    });
    sendSession(res, 200, session, user, cookies);
  });

  return router;
}
