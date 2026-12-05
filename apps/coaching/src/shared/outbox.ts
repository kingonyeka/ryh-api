import { withTraceContext } from '@ryh/events';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { outboxMessages, type CoachingSchema } from '../db/schema';
import type { CoachingEventType } from './events';

/** A database handle or an open transaction. */
export type Db = Pick<
  NodePgDatabase<CoachingSchema>,
  'insert' | 'update' | 'select' | 'query' | 'delete' | 'execute' | 'transaction'
>;

/** Saves an event in the same transaction as the change that caused it (see identity). */
export async function enqueueEvent(
  db: Db,
  type: CoachingEventType,
  payload: Record<string, unknown>,
): Promise<void> {
  // The trace of the request goes with the event (see @ryh/events withTraceContext).
  await db.insert(outboxMessages).values({ type, payload: withTraceContext(payload) });
}
