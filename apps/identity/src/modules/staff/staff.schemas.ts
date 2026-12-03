import { z } from 'zod';
import { isPermission, type Permission } from '@ryh/auth';
import { emailSchema, fullNameSchema } from '../../shared/fields';
import { passwordSchema } from '../../shared/password';

const token = z.string().trim().min(10).max(200);
const code = z.string().trim().min(6, 'Enter the 6-digit code').max(12);

export const staffLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(128),
});

export const mfaTokenSchema = z.object({ mfaToken: token });

export const mfaConfirmSchema = z.object({ mfaToken: token, code });

/** The 6-digit code, or a recovery code ("Lost your phone?"). Exactly one. */
export const mfaVerifySchema = z
  .object({
    mfaToken: token,
    code: code.optional(),
    recoveryCode: z.string().trim().min(8).max(20).optional(),
  })
  .refine((body) => Boolean(body.code) !== Boolean(body.recoveryCode), {
    message: 'Send either code or recoveryCode',
    path: ['code'],
  });

export const linkTokenSchema = z.object({ token });

export const acceptInviteSchema = z.object({
  token,
  password: passwordSchema,
  /** Optional: lets them correct the name the inviter typed. */
  fullName: fullNameSchema.optional(),
});

export const staffForgotSchema = z.object({ email: emailSchema });

export const staffResetSchema = z.object({ token, password: passwordSchema });

export const updateMeSchema = z.object({ fullName: fullNameSchema });

export const staffChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(128),
  newPassword: passwordSchema,
});

export const recoveryCodesSchema = z.object({ code });

// ── Admin: staff and roles ────────────────────────────────────────────────────────────────────

const page = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
};

export const staffListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['invited', 'active', 'deactivated']).optional(),
  roleId: z.uuid().optional(),
  ...page,
});

export const idParamsSchema = z.object({ id: z.uuid() });

const roleIds = z.array(z.uuid()).min(1, 'Choose at least one role').max(20);

export const inviteStaffSchema = z.object({
  email: emailSchema,
  fullName: fullNameSchema,
  roleIds,
});

export const updateStaffSchema = z
  .object({ fullName: fullNameSchema.optional(), roleIds: roleIds.optional() })
  .refine((body) => body.fullName !== undefined || body.roleIds !== undefined, {
    message: 'Nothing to change',
  });

const permissionList = z
  .array(z.string())
  .max(100)
  .refine((list) => list.every(isPermission), { message: 'Unknown permission' })
  .transform((list) => list as Permission[]);

const roleName = z.string().trim().min(2, 'Name the role').max(50);
const roleDescription = z.string().trim().max(200);

export const createRoleSchema = z.object({
  name: roleName,
  description: roleDescription.optional(),
  permissions: permissionList.refine((list) => list.length > 0, {
    message: 'Choose at least one permission',
  }),
});

export const updateRoleSchema = z
  .object({
    name: roleName.optional(),
    description: roleDescription.optional(),
    permissions: permissionList.optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Nothing to change',
  });

// ── Admin: members ────────────────────────────────────────────────────────────────────────────

export const memberListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  ...page,
});

export const disableMemberSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
