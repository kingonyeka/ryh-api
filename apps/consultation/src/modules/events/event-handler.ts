import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { processedEvents, type ConsultationSchema } from '../../db/schema';
import { ConsumedEvents } from '../../shared/events';
import type { BookingService, OrderEvent } from '../booking/booking.service';

/**
 * What consultation does with other services' events (queue consultation.events). Every step is
 * safe to repeat; handled event IDs are also recorded, so a redelivery is skipped outright.
 */
export class ConsultationEventHandler {
  constructor(
    private readonly db: NodePgDatabase<ConsultationSchema>,
    private readonly bookings: BookingService,
    private readonly logger: Logger,
  ) {}

  async handle(event: EventEnvelope): Promise<'duplicate' | 'handled' | 'ignored'> {
    const seen = await this.db.query.processedEvents.findFirst({
      where: eq(processedEvents.eventId, event.id),
    });
    if (seen) return 'duplicate';

    const payload = event.payload as unknown as OrderEvent & { userId: string; orderId: string };
    let result: 'handled' | 'ignored' = 'handled';
    switch (event.type) {
      case ConsumedEvents.orderConfirmed:
      case ConsumedEvents.orderReinstated:
        await this.bookings.confirmFromOrder(payload);
        break;
      case ConsumedEvents.orderCancelled:
        await this.bookings.cancelFromOrder(payload, 'payment_not_completed');
        break;
      case ConsumedEvents.orderRefunded:
        await this.bookings.cancelFromOrder(payload, 'refunded');
        break;
      case ConsumedEvents.guestProvisioned:
        if (payload.orderId && payload.userId) {
          await this.bookings.linkGuest(payload.orderId, payload.userId);
        }
        break;
      default:
        result = 'ignored';
    }
    await this.db
      .insert(processedEvents)
      .values({ eventId: event.id, type: event.type })
      .onConflictDoNothing();
    if (result === 'handled')
      this.logger.info({ eventId: event.id, type: event.type }, 'Event handled');
    return result;
  }
}
