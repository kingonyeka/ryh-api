import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { forbidden } from './errors';

/** The header Kong adds to every request it forwards to a service. */
export const GATEWAY_SECRET_HEADER = 'x-gateway-secret';

export interface GatewaySecretOptions {
  /** The shared secret Kong sends (GATEWAY_SECRET). */
  secret: string;
  /** Paths answered without the secret, e.g. ['/health'] so the host's health checks still work. */
  exemptPaths?: readonly string[];
}

/**
 * Refuses requests that didn't come through the API gateway. On Render's free plan a service
 * has a public URL; this stops anyone calling it directly and skipping Kong's rate limits.
 */
export function requireGatewaySecret({
  secret,
  exemptPaths = [],
}: GatewaySecretOptions): RequestHandler {
  const expected = Buffer.from(secret);
  const isExempt = (path: string) =>
    exemptPaths.some((exempt) => path === exempt || path.startsWith(`${exempt}/`));

  return (req, _res, next) => {
    if (isExempt(req.path)) return next();
    const given = Buffer.from(req.get(GATEWAY_SECRET_HEADER) ?? '');
    // Compare in constant time so the secret can't be guessed from response timings.
    if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
    next(forbidden('Requests must go through the API gateway.', 'gateway_required'));
  };
}
