import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';

import { type Permission, type Principal, type PrincipalKind } from './principal';

export const IS_PUBLIC = 'ryh:auth:public';
export const REQUIRED_PERMISSIONS = 'ryh:auth:permissions';
export const ALLOWED_KINDS = 'ryh:auth:kinds';

/** Opt a route out of authentication (health checks, sign-in, webhooks with their own signature check). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Caller needs every listed permission. */
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

/** Restrict a route to some caller kinds, e.g. patients only. */
export const AllowKinds = (...kinds: PrincipalKind[]) => SetMetadata(ALLOWED_KINDS, kinds);

/** Inject the verified caller: `me(@CurrentPrincipal() principal: Principal)`. */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal | undefined =>
    ctx.switchToHttp().getRequest<{ user?: Principal }>().user,
);
