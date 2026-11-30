import { createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError, unauthorized } from '@ryh/http';

export type ProviderName = 'google' | 'apple';

export interface ProviderConfig {
  name: ProviderName;
  /** Your app's client IDs with this provider (web, iOS, …). Tokens for any other app are refused. */
  clientIds: readonly string[];
  /** Who may have issued the token, e.g. https://accounts.google.com */
  issuers: readonly string[];
  /** Where the provider publishes its public signing keys. */
  jwksUrl: string;
}

/** Google and Apple publish their keys here and sign ID tokens with RS256. */
export const PROVIDER_DEFAULTS: Record<ProviderName, Omit<ProviderConfig, 'clientIds'>> = {
  google: {
    name: 'google',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
  },
  apple: {
    name: 'apple',
    issuers: ['https://appleid.apple.com'],
    jwksUrl: 'https://appleid.apple.com/auth/keys',
  },
};

/** Who the provider says this person is. */
export interface ProviderIdentity {
  provider: ProviderName;
  /** The provider's permanent ID for this person ("sub"). */
  subject: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

export type ProviderTokenVerifier = (idToken: string, nonce?: string) => Promise<ProviderIdentity>;

const KEY_CACHE_MS = 60 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 60 * 1000;

const invalidToken = () =>
  unauthorized('We could not verify your sign-in. Please try again.', 'provider_token_invalid');

/**
 * Checks an ID token the frontend got from Google or Apple: signed by the provider, meant for
 * our app, not expired, and (when the frontend sent one) carrying the expected nonce.
 * The provider's public keys are fetched once and cached.
 */
export function createProviderVerifier(
  config: ProviderConfig,
  fetchFn: typeof fetch = fetch,
): ProviderTokenVerifier {
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;

  const loadKeys = async () => {
    const res = await fetchFn(config.jwksUrl, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`${config.name} keys request failed with ${res.status}`);
    const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
    const next = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kid && jwk.kty === 'RSA')
        next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    }
    keys = next;
    fetchedAt = Date.now();
  };

  const keyFor = async (kid: string) => {
    const age = Date.now() - fetchedAt;
    if (age > KEY_CACHE_MS || (!keys.has(kid) && age > REFRESH_COOLDOWN_MS)) {
      try {
        await loadKeys();
      } catch {
        // Never fetched successfully: we can't check any token until the provider is back.
        if (keys.size === 0) {
          throw new AppError(
            503,
            'provider_unavailable',
            'Sign-in with this provider is temporarily unavailable. Please try again shortly.',
          );
        }
      }
    }
    return keys.get(kid);
  };

  return async (idToken, nonce) => {
    const decoded = jwt.decode(idToken, { complete: true });
    const kid = decoded?.header.kid;
    if (!decoded || decoded.header.alg !== 'RS256' || !kid) throw invalidToken();

    const key = await keyFor(kid);
    if (!key) throw invalidToken();

    let claims: jwt.JwtPayload;
    try {
      claims = jwt.verify(idToken, key, {
        algorithms: ['RS256'],
        audience: config.clientIds as [string, ...string[]],
        issuer: config.issuers as [string, ...string[]],
        clockTolerance: 5,
      }) as jwt.JwtPayload;
    } catch {
      throw invalidToken();
    }

    if (typeof claims.sub !== 'string' || (nonce !== undefined && claims.nonce !== nonce)) {
      throw invalidToken();
    }

    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : undefined;
    // Apple sends email_verified as the string "true"; Google as a boolean.
    const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
    const name = typeof claims.name === 'string' ? claims.name : undefined;

    return {
      provider: config.name,
      subject: claims.sub,
      emailVerified,
      ...(email ? { email } : {}),
      ...(name ? { name } : {}),
    };
  };
}
