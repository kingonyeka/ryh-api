import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { outboxMessages, type VideoSchema } from '../db/schema';
import type { VideoEventType } from './events';

/** A database handle or an open transaction. */
export type Db = Pick<
  NodePgDatabase<VideoSchema>,
  'insert' | 'update' | 'select' | 'query' | 'delete' | 'execute'
>;

/** Saves an event in the same transaction as the change that caused it (see identity). */
export async function enqueueEvent(
  db: Db,
  type: VideoEventType,
  payload: Record<string, unknown>,
): Promise<void> {
  await db.insert(outboxMessages).values({ type, payload });
}
