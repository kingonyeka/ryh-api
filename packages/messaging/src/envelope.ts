import { randomUUID } from 'node:crypto';

import { z } from 'zod';

/**
 * Every event on the bus is wrapped in this envelope (architecture doc, section 5).
 * `data` carries IDs, not health data, unless the consumer is a health-data service.
 */
export const eventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  type: z.string().regex(/^[a-z]+(\.[a-z_]+)+$/, 'type must look like "booking.confirmed"'),
  version: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  producer: z.string().min(1),
  correlationId: z.string().min(1),
  causationId: z.string().min(1).optional(),
  subjectId: z.string().min(1),
  data: z.record(z.unknown()),
});

export type EventEnvelope<TData extends Record<string, unknown> = Record<string, unknown>> = Omit<
  z.infer<typeof eventEnvelopeSchema>,
  'data'
> & { data: TData };

export interface CreateEventInput<TData extends Record<string, unknown>> {
  type: string;
  version?: number;
  producer: string;
  correlationId: string;
  causationId?: string;
  subjectId: string;
  data: TData;
}

export function createEvent<TData extends Record<string, unknown>>(
  input: CreateEventInput<TData>,
  now: () => Date = () => new Date(),
): EventEnvelope<TData> {
  const event: EventEnvelope<TData> = {
    eventId: randomUUID(),
    version: 1,
    occurredAt: now().toISOString(),
    ...input,
  };
  eventEnvelopeSchema.parse(event);
  return event;
}

export function parseEvent(raw: unknown): EventEnvelope {
  return eventEnvelopeSchema.parse(raw);
}
