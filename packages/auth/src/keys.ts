import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type JsonWebKey,
} from 'node:crypto';

/** A public key in JWKS format, as served at /.well-known/jwks.json. */
export interface PublicJwk extends JsonWebKey {
  kid: string;
  alg: 'ES256';
  use: 'sig';
}

export interface Jwks {
  keys: PublicJwk[];
}

/**
 * Creates a new ES256 (P-256) key pair. Used by a setup script to make the identity signing key
 * and by tests. In production the private key comes from a secret, never from code.
 */
export function generateSigningKey(): { privateKeyPem: string } {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}

/** Derives the public JWK that other services use to verify tokens signed by this key. */
export function toPublicJwk(privateKeyPem: string, kid: string): PublicJwk {
  const publicKey = createPublicKey(createPrivateKey(privateKeyPem));
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
    throw new Error('Signing key must be an EC P-256 key');
  }
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid, alg: 'ES256', use: 'sig' };
}
