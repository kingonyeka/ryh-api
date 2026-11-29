import { Router } from 'express';
import { parse } from '@ryh/http';
import { toPublicUser } from '../account/public-user';
import { setRefreshCookie, type CookieSettings } from '../sessions/cookies';
import {
  completeRegistrationSchema,
  resendRegistrationCodeSchema,
  startRegistrationSchema,
  verifyRegistrationSchema,
} from './registration.schemas';
import type { RegistrationService } from './registration.service';

export function registrationRouter(
  registration: RegistrationService,
  cookies: CookieSettings,
): Router {
  const router = Router();

  /** POST /v1/auth/register — step 1: details; sends the 6-digit code by SMS and email. */
  router.post('/v1/auth/register', async (req, res) => {
    const input = parse(startRegistrationSchema, req.body);
    res.status(201).json(await registration.start(input));
  });

  /** POST /v1/auth/register/resend — "Didn't get it? Resend code". */
  router.post('/v1/auth/register/resend', async (req, res) => {
    const { registrationId } = parse(resendRegistrationCodeSchema, req.body);
    res.json(await registration.resend(registrationId));
  });

  /** POST /v1/auth/register/verify — step 2: check the code. */
  router.post('/v1/auth/register/verify', async (req, res) => {
    const { registrationId, code } = parse(verifyRegistrationSchema, req.body);
    res.json(await registration.verify(registrationId, code));
  });

  /** POST /v1/auth/register/complete — step 3: set the password; creates the account and signs in. */
  router.post('/v1/auth/register/complete', async (req, res) => {
    const { registrationToken, password, rememberMe } = parse(completeRegistrationSchema, req.body);
    const { user, session } = await registration.complete(registrationToken, password, {
      persistent: rememberMe,
      userAgent: req.header('user-agent'),
      ipAddress: req.ip,
    });

    setRefreshCookie(res, session, cookies);
    res.status(201).json({
      accessToken: session.accessToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      user: toPublicUser(user),
    });
  });

  return router;
}
