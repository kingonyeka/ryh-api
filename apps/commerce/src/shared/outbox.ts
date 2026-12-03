import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { outboxMessages, type CommerceSchema } from '../db/schema';
import type { CommerceEventType } from './events';

/** A database handle or an open transaction. */
export type Db = Pick<
  NodePgDatabase<CommerceSchema>,
  'insert' | 'update' | 'select' | 'query' | 'delete' | 'execute'
>;

/** Saves an event in the same transaction as the change that caused it (see identity). */
export async function enqueueEvent(
  db: Db,
  type: CommerceEventType,
  payload: Record<string, unknown>,
): Promise<void> {
  await db.insert(outboxMessages).values({ type, payload });
}
