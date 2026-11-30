import { Router } from 'express';
import { parse } from '@ryh/http';
import {
  checkResetTokenSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from './password-reset.schemas';
import type { PasswordResetService } from './password-reset.service';

export function passwordResetRouter(resets: PasswordResetService): Router {
  const router = Router();

  /** POST /v1/auth/password/forgot — always 202, whether or not the account exists. */
  router.post('/v1/auth/password/forgot', async (req, res) => {
    const { email } = parse(forgotPasswordSchema, req.body);
    res.status(202).json(await resets.request(email));
  });

  /** POST /v1/auth/password/reset/check — is this link still good? */
  router.post('/v1/auth/password/reset/check', async (req, res) => {
    const { token } = parse(checkResetTokenSchema, req.body);
    res.json(await resets.check(token));
  });

  /** POST /v1/auth/password/reset — set the new password; every device is signed out. */
  router.post('/v1/auth/password/reset', async (req, res) => {
    const { token, password } = parse(resetPasswordSchema, req.body);
    await resets.reset(token, password);
    res.json({ passwordUpdated: true });
  });

  return router;
}
