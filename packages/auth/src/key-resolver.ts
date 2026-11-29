import { createPublicKey, type KeyObject } from 'node:crypto';
import type { Jwks, PublicJwk } from './keys';

/** Finds the public key for a token's `kid`. Returns undefined if the key is unknown. */
export type KeyResolver = (kid: string) => Promise<KeyObject | undefined>;

function toKeyMap(jwks: Jwks): Map<string, KeyObject> {
  const map = new Map<string, KeyObject>();
  for (const jwk of jwks.keys) {
    if (jwk.alg === 'ES256' && jwk.use === 'sig') {
      map.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    }
  }
  return map;
}

/** Keys known up front, e.g. identity verifying its own tokens, or tests. */
export function staticKeys(jwks: Jwks): KeyResolver {
  const keys = toKeyMap(jwks);
  return (kid) => Promise.resolve(keys.get(kid));
}

export interface RemoteJwksOptions {
  /** e.g. http://identity:3001/.well-known/jwks.json (internal network, not through Kong). */
  url: string;
  /** How long fetched keys are trusted before re-fetching. */
  cacheTtlMs?: number;
  /** Minimum gap between fetches, so bad tokens with random kids can't flood identity. */
  cooldownMs?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/**
 * Fetches identity's public keys and caches them, so verifying a token needs no network call
 * almost all the time. An unknown kid (after a key rotation) triggers one early refresh.
 */
export function remoteJwks({
  url,
  cacheTtlMs = 10 * 60_000,
  cooldownMs = 30_000,
  timeoutMs = 3_000,
  fetchFn = fetch,
}: RemoteJwksOptions): KeyResolver {
  let keys = new Map<string, KeyObject>();
  let fetchedAt: number | undefined;
  let inFlight: Promise<void> | undefined;

  const refresh = async () => {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`JWKS fetch failed with status ${res.status}`);
    const body = (await res.json()) as { keys?: PublicJwk[] };
    keys = toKeyMap({ keys: Array.isArray(body.keys) ? body.keys : [] });
    fetchedAt = Date.now();
  };

  const refreshOnce = () => {
    inFlight ??= refresh().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };

  return async (kid) => {
    const age = fetchedAt === undefined ? Infinity : Date.now() - fetchedAt;
    const stale = age > cacheTtlMs;
    const unknownAndAllowed = !keys.has(kid) && age > cooldownMs;
    if (stale || unknownAndAllowed) {
      try {
        await refreshOnce();
      } catch (err) {
        // Keep serving cached keys if identity is briefly unreachable.
        if (keys.size === 0) throw err;
      }
    }
    return keys.get(kid);
  };
}
