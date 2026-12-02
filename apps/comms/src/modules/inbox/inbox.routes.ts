import { Router } from 'express';
import { and, count, desc, eq, isNull, lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { authenticate, getPrincipal, type TokenVerifier } from '@ryh/auth';
import { notFound, parse } from '@ryh/http';
import { notifications, type CommsSchema, type InAppNotification } from '../../db/schema';

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** Paging: pass the previous page's nextBefore. */
  before: z.iso.datetime().optional(),
});
const idParams = z.object({ id: z.uuid() });

const toJson = (row: InAppNotification) => ({
  id: row.id,
  category: row.category,
  title: row.title,
  body: row.body,
  link: row.link,
  readAt: row.readAt,
  createdAt: row.createdAt,
});

/** The bell: the member's in-app notifications. */
export function inboxRouter(db: NodePgDatabase<CommsSchema>, verifier: TokenVerifier): Router {
  const router = Router();
  router.use('/v1/notifications', authenticate(verifier));

  const unreadCount = async (userId: string) => {
    const [row] = await db
      .select({ value: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return row?.value ?? 0;
  };

  /** GET /v1/notifications?limit=20&before=… — newest first, with the unread count ("2 new"). */
  router.get('/v1/notifications', async (req, res) => {
    const { limit, before } = parse(listQuery, req.query);
    const { id: userId } = getPrincipal(req);
    const rows = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          before ? lt(notifications.createdAt, new Date(before)) : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    res.json({
      notifications: page.map(toJson),
      unreadCount: await unreadCount(userId),
      nextBefore: rows.length > limit ? page.at(-1)!.createdAt : null,
    });
  });

  /** POST /v1/notifications/read-all — "Mark all read". */
  router.post('/v1/notifications/read-all', async (req, res) => {
    const { id: userId } = getPrincipal(req);
    const updated = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    res.json({ updated: updated.length, unreadCount: 0 });
  });

  /** POST /v1/notifications/:id/read — opened one notification. */
  router.post('/v1/notifications/:id/read', async (req, res) => {
    const { id } = parse(idParams, req.params);
    const { id: userId } = getPrincipal(req);
    const row = await db.query.notifications.findFirst({
      where: and(eq(notifications.id, id), eq(notifications.userId, userId)),
    });
    if (!row) throw notFound('Notification not found', 'notification_not_found');
    const [updated] = row.readAt
      ? [row]
      : await db
          .update(notifications)
          .set({ readAt: new Date() })
          .where(eq(notifications.id, id))
          .returning();
    res.json({ ...toJson(updated!), unreadCount: await unreadCount(userId) });
  });

  return router;
}
