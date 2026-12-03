import jwt from 'jsonwebtoken';
import { unauthorized } from '@ryh/http';
import type { KeyResolver } from './key-resolver';
import { ACCESS_TOKEN_ALGORITHM, type ActorType, type Principal } from './principal';

export interface TokenVerifierOptions {
  issuer: string;
  audience: string;
  keys: KeyResolver;
  /** Allowed clock difference between servers. */
  clockToleranceSeconds?: number;
}

export interface TokenVerifier {
  /** Returns the caller, or throws a 401 AppError with code token_invalid / token_expired. */
  verify(token: string): Promise<Principal>;
}

const ACTOR_TYPES: readonly ActorType[] = ['client', 'staff', 'service'];

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function createTokenVerifier({
  issuer,
  audience,
  keys,
  clockToleranceSeconds = 5,
}: TokenVerifierOptions): TokenVerifier {
  const invalid = () => unauthorized('Access token is invalid', 'token_invalid');

  return {
    async verify(token) {
      const decoded = jwt.decode(token, { complete: true });
      const kid = decoded?.header.kid;
      // Only ES256 is accepted. This blocks "alg: none" and algorithm-confusion attacks.
      if (!decoded || decoded.header.alg !== ACCESS_TOKEN_ALGORITHM || !kid) throw invalid();

      const key = await keys(kid);
      if (!key) throw invalid();

      let payload: jwt.JwtPayload;
      try {
        payload = jwt.verify(token, key, {
          algorithms: [ACCESS_TOKEN_ALGORITHM],
          issuer,
          audience,
          clockTolerance: clockToleranceSeconds,
          complete: false,
        }) as jwt.JwtPayload;
      } catch (err) {
        if (err instanceof jwt.TokenExpiredError) {
          throw unauthorized('Access token has expired', 'token_expired');
        }
        throw invalid();
      }

      const { sub, jti, typ, sid, perms, email, name } = payload as jwt.JwtPayload &
        Record<string, unknown>;
      if (
        typeof sub !== 'string' ||
        typeof jti !== 'string' ||
        !ACTOR_TYPES.includes(typ as ActorType) ||
        !isStringArray(perms) ||
        (sid !== undefined && typeof sid !== 'string')
      ) {
        throw invalid();
      }

      return {
        id: sub,
        type: typ as ActorType,
        permissions: new Set(perms),
        tokenId: jti,
        ...(typeof sid === 'string' ? { sessionId: sid } : {}),
        ...(typeof email === 'string' ? { email } : {}),
        ...(typeof name === 'string' && name ? { name } : {}),
      };
    },
  };
}
