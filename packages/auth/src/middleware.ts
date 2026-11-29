import type { Request, RequestHandler } from 'express';
import { forbidden, unauthorized } from '@ryh/http';
import type { ActorType, Principal } from './principal';
import type { TokenVerifier } from './verifier';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The verified caller. Set by authenticate() or optionalAuthenticate(). */
      auth?: Principal;
    }
  }
}

function bearerToken(req: Request): string | undefined {
  const header = req.header('authorization');
  if (!header) return undefined;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}

/**
 * Requires a valid access token. Mount it on every router that isn't explicitly public,
 * so new routes are protected by default:
 *
 *   app.use(publicRoutes);
 *   app.use(authenticate(verifier));
 *   app.use(protectedRoutes);
 */
export function authenticate(verifier: TokenVerifier): RequestHandler {
  return async (req, _res, next) => {
    const token = bearerToken(req);
    if (!token) throw unauthorized('Sign in to continue', 'token_missing');
    req.auth = await verifier.verify(token);
    next();
  };
}

/** Attaches the caller if a valid token is sent, but lets anonymous requests through. */
export function optionalAuthenticate(verifier: TokenVerifier): RequestHandler {
  return async (req, _res, next) => {
    const token = bearerToken(req);
    if (token) req.auth = await verifier.verify(token);
    next();
  };
}

/** The caller, for use inside handlers that sit behind authenticate(). */
export function getPrincipal(req: Request): Principal {
  if (!req.auth) throw unauthorized('Sign in to continue', 'token_missing');
  return req.auth;
}

/** Allows only the listed kinds of caller, e.g. requireActorType('staff') for admin routes. */
export function requireActorType(...types: ActorType[]): RequestHandler {
  return (req, _res, next) => {
    const principal = getPrincipal(req);
    if (!types.includes(principal.type)) throw forbidden();
    next();
  };
}

/** Requires every listed permission, e.g. requirePermission('orders:refund'). */
export function requirePermission(...permissions: string[]): RequestHandler {
  return (req, _res, next) => {
    const principal = getPrincipal(req);
    const missing = permissions.filter((permission) => !principal.permissions.has(permission));
    if (missing.length > 0) throw forbidden();
    next();
  };
}
