import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { orders, processedEvents, type CommerceSchema } from '../../db/schema';
import type { CreditService } from '../credits/credit.service';
import type { AdminOrdersService } from '../admin/admin-orders.service';
import { loadOrderDetail } from '../orders/order-view';

/** Refunds commerce makes on its own (a member cancelling 24 h+ ahead) are recorded as this. */
export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

/** Events commerce reacts to (queue commerce.events). */
export const CommerceConsumedEvents = {
  /** A guest who paid now has an account: their order moves to it ("Purchases & receipts"). */
  guestProvisioned: 'identity.guest.provisioned.v1',
  /** A paid visit was cancelled; `refund: true` → refund the order in full. */
  bookingCancelled: 'consultation.booking.cancelled.v1',
} as const;

export class CommerceEventHandler {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly logger: Logger,
    private readonly credits?: CreditService,
    private readonly adminOrders?: AdminOrdersService,
  ) {}

  async handle(event: EventEnvelope): Promise<'duplicate' | 'handled' | 'ignored'> {
    if (event.type === CommerceConsumedEvents.bookingCancelled) return this.refundCancelled(event);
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

  /**
   * The member cancelled 24 hours or more ahead (or staff chose to refund): every payment on the
   * order is refunded in full. The refund is asked of the provider first and only then is the
   * event marked done, so a provider outage means a retry, not a lost refund. A payment already
   * refunded is skipped.
   */
  private async refundCancelled(
    event: EventEnvelope,
  ): Promise<'duplicate' | 'handled' | 'ignored'> {
    const seen = await this.db.query.processedEvents.findFirst({
      where: eq(processedEvents.eventId, event.id),
    });
    if (seen) return 'duplicate';
    const { orderId, refund, reference } = event.payload as {
      orderId?: string | null;
      refund?: boolean;
      reference?: string;
    };
    let outcome: 'handled' | 'ignored' = 'ignored';
    if (refund && orderId && this.adminOrders) {
      const detail = await loadOrderDetail(this.db, orderId).catch(() => undefined);
      for (const payment of detail?.payments ?? []) {
        if (payment.status !== 'succeeded') continue;
        const refunded = detail!.refunds
          .filter((r) => r.paymentId === payment.id && r.status !== 'failed')
          .reduce((sum, r) => sum + r.amount, 0);
        if (refunded >= payment.amount) continue;
        await this.adminOrders.refund(SYSTEM_ACTOR_ID, orderId, {
          paymentId: payment.id,
          reason: `Consultation ${reference ?? ''} cancelled 24 hours or more ahead`.replace(
            '  ',
            ' ',
          ),
        });
        outcome = 'handled';
      }
      this.logger.info({ orderId, bookingReference: reference }, 'Cancelled consultation refunded');
    }
    await this.db
      .insert(processedEvents)
      .values({ eventId: event.id, type: event.type })
      .onConflictDoNothing();
    return outcome;
  }
}
