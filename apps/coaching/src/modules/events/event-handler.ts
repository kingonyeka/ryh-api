import type { EventEnvelope } from '@ryh/events';
import { processedEvents } from '../../db/schema';
import type { Ctx } from '../../shared/context';
import { ConsumedEvents } from '../../shared/events';
import type { ClassService } from '../classes/class.service';
import type { EnrolmentService, OrderEvent } from '../enrolments/enrolment.service';

/**
 * Everything coaching hears from other services. Each event is handled once (processed_events)
 * and in one transaction with what it changes, so a redelivery or a crash half-way is safe.
 */
export class CoachingEventHandler {
  constructor(
    private readonly ctx: Ctx,
    private readonly enrolments: EnrolmentService,
    private readonly classes: ClassService,
  ) {}

  async handle(event: EventEnvelope): Promise<'handled' | 'duplicate' | 'ignored'> {
    if (!(Object.values(ConsumedEvents) as string[]).includes(event.type)) return 'ignored';
    return this.ctx.db.transaction(async (tx) => {
      const [first] = await tx
        .insert(processedEvents)
        .values({ eventId: event.id, type: event.type })
        .onConflictDoNothing()
        .returning();
      if (!first) return 'duplicate';
      const payload = event.payload;
      const order = payload as unknown as OrderEvent;
      let handled: boolean;
      switch (event.type) {
        case ConsumedEvents.orderConfirmed:
          handled = await this.enrolments.confirmFromOrder(tx, order);
          break;
        case ConsumedEvents.orderReinstated:
          handled = await this.enrolments.resumeForOrder(tx, order);
          break;
        case ConsumedEvents.installmentOverdue:
          handled = await this.enrolments.pauseForOrder(tx, order.orderId);
          break;
        case ConsumedEvents.orderCancelled:
          handled = await this.enrolments.endForOrder(tx, order, 'cancelled');
          break;
        case ConsumedEvents.orderRefunded:
          handled = await this.enrolments.endForOrder(tx, order, 'refunded');
          break;
        case ConsumedEvents.guestProvisioned:
          handled = await this.enrolments.claimGuest(
            tx,
            payload as { userId: string; orderId: string; fullName?: string | null },
          );
          break;
        case ConsumedEvents.videoCompleted:
          handled = await this.enrolments.lessonWatched(
            tx,
            payload as { userId: string; videoId: string },
          );
          break;
        case ConsumedEvents.replayReady:
        case ConsumedEvents.replayFailed:
          handled = await this.classes.replayFromVideo(
            tx,
            event.type === ConsumedEvents.replayReady,
            payload as { sessionId: string },
          );
          break;
        /* istanbul ignore next -- every consumed type is listed above */
        default:
          handled = false;
      }
      return handled ? 'handled' : 'ignored';
    });
  }
}
