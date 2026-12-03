import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { orders, processedEvents, type CommerceSchema } from '../../db/schema';
import type { CreditService } from '../credits/credit.service';

/** Events commerce reacts to (queue commerce.events). */
export const CommerceConsumedEvents = {
  /** A guest who paid now has an account: their order moves to it ("Purchases & receipts"). */
  guestProvisioned: 'identity.guest.provisioned.v1',
} as const;

export class CommerceEventHandler {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly logger: Logger,
    private readonly credits?: CreditService,
  ) {}

  async handle(event: EventEnvelope): Promise<'duplicate' | 'handled' | 'ignored'> {
    return this.db.transaction(async (tx) => {
      const [fresh] = await tx
        .insert(processedEvents)
        .values({ eventId: event.id, type: event.type })
        .onConflictDoNothing()
        .returning({ eventId: processedEvents.eventId });
      if (!fresh) return 'duplicate';
      if (event.type !== CommerceConsumedEvents.guestProvisioned) return 'ignored';

      const { orderId, userId } = event.payload as { orderId?: string; userId?: string };
      if (!orderId || !userId) return 'ignored';
      const updated = await tx
        .update(orders)
        .set({ userId })
        .where(and(eq(orders.id, orderId), isNull(orders.userId)))
        .returning();
      // A guest's paid consultation earns its credit now that there's an account to hold it.
      for (const order of updated) await this.credits?.grantFromOrder(tx, order);
      this.logger.info(
        { orderId, userId, linked: updated.length },
        'Guest order linked to account',
      );
      return 'handled';
    });
  }
}
