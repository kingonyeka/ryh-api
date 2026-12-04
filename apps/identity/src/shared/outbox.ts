import { withTraceContext } from '@ryh/events';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { outboxMessages, type IdentitySchema } from '../db/schema';
import type { IdentityEventType } from './events';

/** A database handle or an open transaction; both can write to the outbox. */
export type Db = Pick<NodePgDatabase<IdentitySchema>, 'insert' | 'update' | 'select' | 'query'>;

/**
 * Saves an event in the same transaction as the change that caused it. A separate publisher
 * (added with the events package) sends it to RabbitMQ, so nothing is lost if RabbitMQ is down.
 */
export async function enqueueEvent(
  db: Db,
  type: IdentityEventType,
  payload: Record<string, unknown>,
): Promise<void> {
  // The trace of the request goes with the event (see @ryh/events withTraceContext).
  await db.insert(outboxMessages).values({ type, payload: withTraceContext(payload) });
}
