import { Router } from 'express';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { authenticate, getPrincipal, type TokenVerifier } from '@ryh/auth';
import { unauthorized } from '@ryh/http';
import { passwordCredentials, users, type IdentitySchema } from '../../db/schema';
import { toPublicUser } from './public-user';

export function accountRouter(db: NodePgDatabase<IdentitySchema>, verifier: TokenVerifier): Router {
  const router = Router();

  /** GET /v1/account/me — the signed-in member ("Welcome, Tolu"). */
  router.get('/v1/account/me', authenticate(verifier), async (req, res) => {
    const { id } = getPrincipal(req);
    const user = await db.query.users.findFirst({ where: eq(users.id, id) });
    if (!user || user.status !== 'active')
      throw unauthorized('Sign in to continue', 'token_invalid');

    const credential = await db.query.passwordCredentials.findFirst({
      where: eq(passwordCredentials.userId, id),
      columns: { userId: true },
    });

    res.json({ ...toPublicUser(user), hasPassword: credential !== undefined });
  });

  return router;
}
