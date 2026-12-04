import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireActorType, requirePermission, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import type { EntitlementService } from '../entitlements/entitlement.service';
import type { AdminVideoService } from './admin.service';

const id = z.object({ id: z.uuid() });
const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Lowercase letters, numbers and dashes')
  .max(80);
const fields = {
  title: z.string().trim().min(2).max(160),
  slug: slug.optional(),
  description: z.string().trim().max(5000).optional(),
  tier: z.enum(['free', 'premium']),
  sortOrder: z.coerce.number().int().min(0).max(1_000_000).optional(),
};
const createBody = z.object(fields);
const updateBody = z
  .object({ ...fields, thumbnailUrl: z.url().nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const uploadBody = z.object({
  /** The file's size in bytes (Vimeo needs it up front). Up to 200 GB. */
  size: z.coerce
    .number()
    .int()
    .min(1)
    .max(200 * 1024 ** 3),
});
const linkBody = z.object({ vimeo: z.string().trim().min(4).max(300) });
const reorderBody = z.object({ ids: z.array(z.uuid()).min(1).max(500) });
const listQuery = z.object({
  status: z.enum(['draft', 'processing', 'ready', 'failed', 'published', 'archived']).optional(),
});
const grantParams = z.object({ id: z.uuid(), userId: z.uuid() });
const grantBody = z.object({ userId: z.uuid() });

/** Staff: /v1/admin/videos (videos:manage) and its grants (video_access:manage). */
export function adminVideosRouter(
  admin: AdminVideoService,
  entitlements: EntitlementService,
  verifier: TokenVerifier,
): Router {
  const router = Router();
  const staff = [authenticate(verifier), requireActorType('staff')];
  const manage = [...staff, requirePermission('videos:manage')];
  const access = [...staff, requirePermission('video_access:manage')];

  router.get('/v1/admin/videos', ...manage, async (req, res) => {
    res.json(await admin.list(parse(listQuery, req.query).status));
  });
  router.post('/v1/admin/videos', ...manage, async (req, res) => {
    res.status(201).json(await admin.create(parse(createBody, req.body)));
  });
  /** PUT /v1/admin/videos/order — `{ ids }` first to last (before /:id). */
  router.put('/v1/admin/videos/order', ...manage, async (req, res) => {
    res.json(await admin.reorder(parse(reorderBody, req.body).ids));
  });
  router.get('/v1/admin/videos/:id', ...manage, async (req, res) => {
    res.json(await admin.get(parse(id, req.params).id));
  });
  router.patch('/v1/admin/videos/:id', ...manage, async (req, res) => {
    res.json(await admin.update(parse(id, req.params).id, parse(updateBody, req.body)));
  });
  /** POST /v1/admin/videos/:id/upload — `{ size }` → a tus URL for the file. */
  router.post('/v1/admin/videos/:id/upload', ...manage, async (req, res) => {
    const { size } = parse(uploadBody, req.body);
    res.json(await admin.startUpload(parse(id, req.params).id, size));
  });
  /** POST /v1/admin/videos/:id/link — `{ vimeo }`: a Vimeo link or ID. */
  router.post('/v1/admin/videos/:id/link', ...manage, async (req, res) => {
    res.json(await admin.link(parse(id, req.params).id, parse(linkBody, req.body).vimeo));
  });
  router.post('/v1/admin/videos/:id/sync', ...manage, async (req, res) => {
    res.json(await admin.sync(parse(id, req.params).id));
  });
  router.post('/v1/admin/videos/:id/publish', ...manage, async (req, res) => {
    res.json(await admin.publish(parse(id, req.params).id));
  });
  router.post('/v1/admin/videos/:id/archive', ...manage, async (req, res) => {
    res.json(await admin.archive(parse(id, req.params).id));
  });

  router.get('/v1/admin/videos/:id/grants', ...access, async (req, res) => {
    res.json(await entitlements.grants(parse(id, req.params).id));
  });
  router.post('/v1/admin/videos/:id/grants', ...access, async (req, res) => {
    const { userId } = parse(grantBody, req.body);
    res.status(201).json(await entitlements.grant(parse(id, req.params).id, userId));
  });
  router.delete('/v1/admin/videos/:id/grants/:userId', ...access, async (req, res) => {
    const params = parse(grantParams, req.params);
    await entitlements.revoke(params.id, params.userId);
    res.status(204).end();
  });

  return router;
}
