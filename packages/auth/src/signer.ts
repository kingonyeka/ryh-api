import { createPrivateKey, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { toPublicJwk, type Jwks } from './keys';
import { ACCESS_TOKEN_ALGORITHM, type AccessTokenClaims, type ActorType } from './principal';

export interface TokenSignerOptions {
  privateKeyPem: string;
  /** Key ID; change it when you rotate keys so verifiers pick the right one. */
  kid: string;
  issuer: string;
  audience: string;
  /** Access tokens are short-lived; refresh tokens (in identity) keep users signed in. */
  ttlSeconds?: number;
}

export interface TokenSubject {
  id: string;
  type: ActorType;
  sessionId?: string;
  permissions: readonly string[];
  email?: string;
  name?: string;
}

export interface SignedToken {
  token: string;
  expiresAt: Date;
}

export interface TokenSigner {
  sign(subject: TokenSubject): SignedToken;
  /** The public half, served by identity at /.well-known/jwks.json. */
  jwks(): Jwks;
}

/** Only the identity service creates a signer. Every other service only verifies. */
export function createTokenSigner({
  privateKeyPem,
  kid,
  issuer,
  audience,
  ttlSeconds = 900,
}: TokenSignerOptions): TokenSigner {
  const key = createPrivateKey(privateKeyPem);
  const publicJwk = toPublicJwk(privateKeyPem, kid);

  return {
    sign({ id, type, sessionId, permissions, email, name }) {
      const claims: AccessTokenClaims = {
        typ: type,
        perms: [...new Set(permissions)].sort(),
        ...(sessionId ? { sid: sessionId } : {}),
        ...(email ? { email } : {}),
        ...(name ? { name } : {}),
      };
      const token = jwt.sign(claims, key, {
        algorithm: ACCESS_TOKEN_ALGORITHM,
        keyid: kid,
        issuer,
        audience,
        subject: id,
        jwtid: randomUUID(),
        expiresIn: ttlSeconds,
      });
      return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
    },
    jwks: () => ({ keys: [publicJwk] }),
  };
}
