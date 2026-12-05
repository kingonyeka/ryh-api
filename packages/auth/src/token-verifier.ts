import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';

import { type Principal, type PrincipalKind } from './principal';

export interface TokenVerifier {
  verify(token: string): Promise<Principal>;
}

export const TOKEN_VERIFIER = Symbol('RYH_TOKEN_VERIFIER');

export interface JwtVerifierOptions {
  issuer: string;
  audience: string;
  /** Remote JWKS URL (production) or a key resolver (tests). */
  jwks: string | JWTVerifyGetKey;
}

const KINDS: readonly PrincipalKind[] = ['patient', 'staff', 'service'];

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** Verifies RS256 access tokens issued by the Identity service. Rejects any other algorithm. */
export class JwtTokenVerifier implements TokenVerifier {
  private readonly keys: JWTVerifyGetKey;

  constructor(private readonly options: JwtVerifierOptions) {
    this.keys =
      typeof options.jwks === 'string'
        ? createRemoteJWKSet(new URL(options.jwks), { cooldownDuration: 30_000, cacheMaxAge: 600_000 })
        : options.jwks;
  }

  async verify(token: string): Promise<Principal> {
    const { payload } = await jwtVerify(token, this.keys, {
      issuer: this.options.issuer,
      audience: this.options.audience,
      algorithms: ['RS256'],
      clockTolerance: 5,
    });

    const kind = payload.kind as PrincipalKind;
    if (!payload.sub || !KINDS.includes(kind)) throw new Error('token is missing sub or kind');

    return {
      sub: payload.sub,
      kind,
      roles: asStringArray(payload.roles),
      permissions: asStringArray(payload.permissions),
      ...(typeof payload.sid === 'string' ? { sessionId: payload.sid } : {}),
    };
  }
}
