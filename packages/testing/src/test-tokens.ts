import { JwtTokenVerifier, type Principal } from '@ryh/auth';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';

export const TEST_ISSUER = 'https://identity.ryh.test';
export const TEST_AUDIENCE = 'ryh-api';

export interface TestTokens {
  verifier: JwtTokenVerifier;
  /** Sign an access token for a principal. Defaults to a patient with no permissions. */
  issue(principal?: Partial<Principal>, expiresIn?: string): Promise<string>;
}

/** A throwaway RS256 key pair and verifier, so tests exercise the real verification path. */
export async function createTestTokens(): Promise<TestTokens> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
  const verifier = new JwtTokenVerifier({
    issuer: TEST_ISSUER,
    audience: TEST_AUDIENCE,
    jwks: createLocalJWKSet({ keys: [jwk] }),
  });

  return {
    verifier,
    issue: (
      { sub = 'usr_test', kind = 'patient', roles = [], permissions = [], sessionId } = {},
      expiresIn = '15m',
    ) =>
      new SignJWT({ kind, roles, permissions, ...(sessionId ? { sid: sessionId } : {}) })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setSubject(sub)
        .setIssuer(TEST_ISSUER)
        .setAudience(TEST_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(expiresIn)
        .sign(privateKey),
  };
}
