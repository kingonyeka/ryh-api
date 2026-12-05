import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, UnauthenticatedError } from '@ryh/errors';

import { ALLOWED_KINDS, IS_PUBLIC, REQUIRED_PERMISSIONS } from './decorators';
import { type Permission, type Principal, type PrincipalKind } from './principal';
import { TOKEN_VERIFIER, type TokenVerifier } from './token-verifier';

interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
  user?: Principal;
}

export const ACCESS_TOKEN_COOKIE = 'ryh_at';

function extractToken(req: AuthRequest): string | undefined {
  const header = req.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (value?.startsWith('Bearer ')) return value.slice(7).trim();
  return req.cookies?.[ACCESS_TOKEN_COOKIE];
}

/**
 * Global guard: every route requires a valid token unless marked @Public().
 * Then checks caller kind and permissions. Deny by default.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<AuthRequest>();
    const token = extractToken(req);
    if (!token) throw new UnauthenticatedError('Sign in to continue');

    try {
      req.user = await this.verifier.verify(token);
    } catch {
      throw new UnauthenticatedError('Your session has expired. Please sign in again.');
    }

    const kinds = this.reflector.getAllAndOverride<PrincipalKind[] | undefined>(ALLOWED_KINDS, targets);
    if (kinds && !kinds.includes(req.user.kind)) throw new ForbiddenError('You do not have access to this');

    const required =
      this.reflector.getAllAndOverride<Permission[] | undefined>(REQUIRED_PERMISSIONS, targets) ?? [];
    const missing = required.filter((p) => !req.user!.permissions.includes(p));
    if (missing.length > 0) {
      throw new ForbiddenError('You do not have permission to do this', { missing });
    }
    return true;
  }
}
