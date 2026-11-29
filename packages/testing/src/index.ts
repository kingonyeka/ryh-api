import {
  createTokenSigner,
  createTokenVerifier,
  generateSigningKey,
  staticKeys,
  type TokenSigner,
  type TokenSubject,
  type TokenVerifier,
} from '@ryh/auth';
import { createLogger, type Logger } from '@ryh/logger';

export const TEST_ISSUER = 'https://identity.ryh.test';
export const TEST_AUDIENCE = 'ryh-api';

/** A logger that prints nothing, so test output stays readable. */
export function silentLogger(): Logger {
  return createLogger({ service: 'test', level: 'silent' });
}

export interface TestAuth {
  signer: TokenSigner;
  verifier: TokenVerifier;
  /** A signed access token for any kind of caller. */
  tokenFor(subject: Partial<TokenSubject> & Pick<TokenSubject, 'type'>): string;
  /** Ready-made header for supertest: request(app).get('/x').set(auth.header({ type: 'client' })) */
  header(subject: Partial<TokenSubject> & Pick<TokenSubject, 'type'>): { authorization: string };
}

/**
 * A throwaway signing key plus a verifier that trusts it, so service tests can call protected
 * routes as a client, a staff member with specific permissions, or another service.
 */
export function createTestAuth(): TestAuth {
  const signer = createTokenSigner({
    privateKeyPem: generateSigningKey().privateKeyPem,
    kid: 'test-key',
    issuer: TEST_ISSUER,
    audience: TEST_AUDIENCE,
  });
  const verifier = createTokenVerifier({
    issuer: TEST_ISSUER,
    audience: TEST_AUDIENCE,
    keys: staticKeys(signer.jwks()),
  });

  const tokenFor: TestAuth['tokenFor'] = (subject) =>
    signer.sign({
      id: subject.id ?? `${subject.type}-test-id`,
      type: subject.type,
      permissions: subject.permissions ?? [],
      ...(subject.sessionId ? { sessionId: subject.sessionId } : {}),
    }).token;

  return {
    signer,
    verifier,
    tokenFor,
    header: (subject) => ({ authorization: `Bearer ${tokenFor(subject)}` }),
  };
}
