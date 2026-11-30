import { generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { PROVIDER_DEFAULTS, type ProviderName } from '../modules/oauth/provider-tokens';

export const GOOGLE_CLIENT_ID = 'test-google-client.apps.googleusercontent.com';
export const APPLE_CLIENT_ID = 'com.reclaimyourhealth.web';

/**
 * Stands in for Google's and Apple's key servers in tests: one RSA key per provider, a fetch
 * that serves their JWKS, and a helper to mint ID tokens exactly like theirs.
 */
export function createFakeProviders() {
  const keys = {
    google: generateKeyPairSync('rsa', { modulusLength: 2048 }),
    apple: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  };
  const kid = { google: 'google-key-1', apple: 'apple-key-1' };
  let fetchCount = 0;
  let failFetches = false;

  const fetchFn: typeof fetch = (input) => {
    fetchCount += 1;
    if (failFetches) return Promise.resolve(new Response('{}', { status: 503 }));
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const provider: ProviderName = url.includes('apple') ? 'apple' : 'google';
    const jwk = { ...keys[provider].publicKey.export({ format: 'jwk' }), kid: kid[provider] };
    const ignored = { kty: 'EC', kid: 'not-rsa', crv: 'P-256', x: 'x', y: 'y' };
    return Promise.resolve(new Response(JSON.stringify({ keys: [jwk, ignored] })));
  };

  function idToken(
    provider: ProviderName,
    claims: Record<string, unknown> = {},
    options: { audience?: string; issuer?: string; expiresIn?: number; keyid?: string } = {},
  ) {
    const { sub = randomUUID(), ...rest } = claims;
    return jwt.sign(
      {
        email: `${provider}.${randomUUID().slice(0, 8)}@example.com`,
        email_verified: provider === 'apple' ? 'true' : true,
        ...rest,
      },
      keys[provider].privateKey,
      {
        algorithm: 'RS256',
        keyid: options.keyid ?? kid[provider],
        subject: String(sub),
        audience: options.audience ?? (provider === 'google' ? GOOGLE_CLIENT_ID : APPLE_CLIENT_ID),
        issuer: options.issuer ?? PROVIDER_DEFAULTS[provider].issuers[0],
        expiresIn: options.expiresIn ?? 600,
      },
    );
  }

  return {
    fetchFn,
    idToken,
    get fetchCount() {
      return fetchCount;
    },
    failFetches(value: boolean) {
      failFetches = value;
    },
  };
}
