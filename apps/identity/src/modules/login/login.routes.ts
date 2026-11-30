import { Router } from 'express';
import { parse } from '@ryh/http';
import type { CookieSettings } from '../sessions/cookies';
import { sendSession } from '../sessions/session-response';
import { loginSchema } from './login.schemas';
import type { LoginService } from './login.service';

export function loginRouter(login: LoginService, cookies: CookieSettings): Router {
  const router = Router();

  /** POST /v1/auth/login — email and password, with "Keep me logged in". */
  router.post('/v1/auth/login', async (req, res) => {
    const { email, password, rememberMe } = parse(loginSchema, req.body);
    const { user, session } = await login.login(email, password, {
      persistent: rememberMe,
      userAgent: req.header('user-agent'),
      ipAddress: req.ip,
    });
    sendSession(res, 200, session, user, cookies);
  });

  return router;
}
