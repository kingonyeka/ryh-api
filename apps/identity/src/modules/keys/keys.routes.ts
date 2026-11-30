import { Router } from 'express';
import type { TokenSigner } from '@ryh/auth';

/**
 * GET /.well-known/jwks.json — identity's public signing keys. Every other service fetches this
 * to verify access tokens. Public keys are safe to share; the private key never leaves identity.
 */
export function keysRouter(signer: TokenSigner): Router {
  const router = Router();
  router.get('/.well-known/jwks.json', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(signer.jwks());
  });
  return router;
}
