import { Router } from 'express';
import { authenticate, getPrincipal, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import {
  changeEmailSchema,
  changePhoneSchema,
  verifyContactSchema,
} from '../account/account.schemas';
import type { ContactChangeService } from './contact-change.service';

/** Changing email or mobile number: a code goes to the new one, entering it makes the change. */
export function contactChangeRouter(
  changes: ContactChangeService,
  verifier: TokenVerifier,
): Router {
  const router = Router();
  router.use(['/v1/account/email', '/v1/account/phone'], authenticate(verifier));

  /** POST /v1/account/email/change — send a code to the new email. 202. */
  router.post('/v1/account/email/change', async (req, res) => {
    const { email } = parse(changeEmailSchema, req.body);
    res.status(202).json(await changes.request(getPrincipal(req).id, 'email', email));
  });

  /** POST /v1/account/email/verify — enter the code; the email changes. */
  router.post('/v1/account/email/verify', async (req, res) => {
    const { code } = parse(verifyContactSchema, req.body);
    res.json(await changes.verify(getPrincipal(req).id, 'email', code));
  });

  /** POST /v1/account/phone/change — send a code to the new number by SMS. 202. */
  router.post('/v1/account/phone/change', async (req, res) => {
    const { phone } = parse(changePhoneSchema, req.body);
    res.status(202).json(await changes.request(getPrincipal(req).id, 'phone', phone));
  });

  /** POST /v1/account/phone/verify — enter the code; the number changes. */
  router.post('/v1/account/phone/verify', async (req, res) => {
    const { code } = parse(verifyContactSchema, req.body);
    res.json(await changes.verify(getPrincipal(req).id, 'phone', code));
  });

  return router;
}
