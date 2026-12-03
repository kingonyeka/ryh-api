import { Router } from 'express';
import { z } from 'zod';
import { parse } from '@ryh/http';
import { passwordSchema } from '../../shared/password';
import type { CookieSettings } from '../sessions/cookies';
import { sendSession } from '../sessions/session-response';
import type { SignInLinkService } from './sign-in-link.service';

const startSchema = z.object({ token: z.string().min(20).max(200) });
const resendSchema = z.object({
  challengeId: z.uuid(),
  /** "Send to email instead" / "Text me instead". Default: the same channel. */
  channel: z.enum(['sms', 'email']).optional(),
});
const confirmSchema = z.object({
  challengeId: z.uuid(),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  /** "Set a password (optional)". */
  password: passwordSchema.optional(),
  rememberMe: z.boolean().default(true),
});

/** The "You're booked" email link: open it, confirm with a code, optionally set a password. */
export function guestAccessRouter(links: SignInLinkService, cookies: CookieSettings): Router {
  const router = Router();

  /** POST /v1/auth/booking-link — the page behind the link: sends the code. 410 link_expired. */
  router.post('/v1/auth/booking-link', async (req, res) => {
    const { token } = parse(startSchema, req.body);
    res.json(await links.start(token));
  });

  router.post('/v1/auth/booking-link/resend', async (req, res) => {
    const { challengeId, channel } = parse(resendSchema, req.body);
    res.json(await links.resend(challengeId, channel));
  });

  /** POST /v1/auth/booking-link/confirm — the code (and a password): signed in. */
  router.post('/v1/auth/booking-link/confirm', async (req, res) => {
    const input = parse(confirmSchema, req.body);
    const { user, session, passwordSet } = await links.confirm(input, {
      userAgent: req.header('user-agent'),
      ipAddress: req.ip,
    });
    sendSession(res, 200, session, user, cookies, { passwordSet });
  });

  return router;
}
