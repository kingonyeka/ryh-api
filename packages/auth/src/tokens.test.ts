import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError } from '@ryh/http';
import {
  createTokenSigner,
  createTokenVerifier,
  generateSigningKey,
  staticKeys,
  toPublicJwk,
  type TokenSubject,
} from './index';

const issuer = 'https://api.ryh.test';
const audience = 'ryh-api';
const { privateKeyPem } = generateSigningKey();
const signer = createTokenSigner({ privateKeyPem, kid: 'k1', issuer, audience });
const verifier = createTokenVerifier({ issuer, audience, keys: staticKeys(signer.jwks()) });

const client: TokenSubject = {
  id: 'user-1',
  type: 'client',
  sessionId: 'session-1',
  permissions: ['account:write', 'account:read', 'account:read'],
};

async function expectAuthError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await expect(promise).rejects.toMatchObject({ status: 401, code });
}

describe('token signing and verification', () => {
  it('round-trips a client token', async () => {
    const { token, expiresAt } = signer.sign(client);
    const principal = await verifier.verify(token);
    expect(principal).toMatchObject({ id: 'user-1', type: 'client', sessionId: 'session-1' });
    expect([...principal.permissions]).toEqual(['account:read', 'account:write']);
    expect(principal.tokenId).toEqual(expect.any(String));
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('carries the email when given one', async () => {
    const withEmail = await verifier.verify(signer.sign({ ...client, email: 'a@b.co' }).token);
    expect(withEmail.email).toBe('a@b.co');
    expect((await verifier.verify(signer.sign(client).token)).email).toBeUndefined();
  });

  it('carries the name when given one', async () => {
    const named = await verifier.verify(signer.sign({ ...client, name: 'Tolu Adebayo' }).token);
    expect(named.name).toBe('Tolu Adebayo');
    expect((await verifier.verify(signer.sign(client).token)).name).toBeUndefined();
  });

  it('omits the session for service tokens', async () => {
    const { token } = signer.sign({ id: 'commerce', type: 'service', permissions: [] });
    const principal = await verifier.verify(token);
    expect(principal.sessionId).toBeUndefined();
  });

  it('publishes only the public key', () => {
    const [key] = signer.jwks().keys;
    expect(key).toMatchObject({ kid: 'k1', alg: 'ES256', use: 'sig', kty: 'EC', crv: 'P-256' });
    expect(key).not.toHaveProperty('d');
  });

  it('rejects expired tokens with token_expired', async () => {
    const shortLived = createTokenSigner({
      privateKeyPem,
      kid: 'k1',
      issuer,
      audience,
      ttlSeconds: -60,
    });
    await expectAuthError(verifier.verify(shortLived.sign(client).token), 'token_expired');
  });

  it('rejects tokens for another issuer or audience', async () => {
    const other = createTokenSigner({ privateKeyPem, kid: 'k1', issuer: 'evil', audience });
    await expectAuthError(verifier.verify(other.sign(client).token), 'token_invalid');
    const otherAud = createTokenSigner({ privateKeyPem, kid: 'k1', issuer, audience: 'other' });
    await expectAuthError(verifier.verify(otherAud.sign(client).token), 'token_invalid');
  });

  it('rejects tokens signed by a different key with the same kid', async () => {
    const attacker = createTokenSigner({
      privateKeyPem: generateSigningKey().privateKeyPem,
      kid: 'k1',
      issuer,
      audience,
    });
    await expectAuthError(verifier.verify(attacker.sign(client).token), 'token_invalid');
  });

  it('rejects unknown key IDs, garbage and tampered tokens', async () => {
    const otherKid = createTokenSigner({ privateKeyPem, kid: 'k2', issuer, audience });
    await expectAuthError(verifier.verify(otherKid.sign(client).token), 'token_invalid');
    await expectAuthError(verifier.verify('not-a-jwt'), 'token_invalid');

    const [header, , signature] = signer.sign(client).token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ sub: 'admin', typ: 'staff', perms: ['*'], iss: issuer, aud: audience }),
    ).toString('base64url');
    await expectAuthError(verifier.verify(`${header}.${forged}.${signature}`), 'token_invalid');
  });

  it('rejects alg "none" and HS256 algorithm-confusion tokens', async () => {
    const claims = {
      sub: 'admin',
      jti: 'x',
      typ: 'staff',
      perms: ['*'],
      iss: issuer,
      aud: audience,
    };
    const none = jwt.sign(claims, '', { algorithm: 'none', keyid: 'k1' });
    await expectAuthError(verifier.verify(none), 'token_invalid');

    const publicPem = JSON.stringify(toPublicJwk(privateKeyPem, 'k1'));
    const hs = jwt.sign(claims, publicPem, { algorithm: 'HS256', keyid: 'k1' });
    await expectAuthError(verifier.verify(hs), 'token_invalid');
  });

  it('rejects validly signed tokens with malformed claims', async () => {
    const key = createPrivateKey(privateKeyPem);
    const sign = (claims: object) =>
      jwt.sign(claims, key, {
        algorithm: 'ES256',
        keyid: 'k1',
        issuer,
        audience,
        subject: 'user-1',
        jwtid: 'id-1',
      });
    await expectAuthError(verifier.verify(sign({ typ: 'root', perms: [] })), 'token_invalid');
    await expectAuthError(verifier.verify(sign({ typ: 'client', perms: 'all' })), 'token_invalid');
    await expectAuthError(
      verifier.verify(sign({ typ: 'client', perms: [], sid: 7 })),
      'token_invalid',
    );
  });

  it('refuses a key that is not EC P-256', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(() => toPublicJwk(rsa, 'k1')).toThrow(/P-256/);
  });
});
