import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { bookings, processedEvents, type ConsultationSchema } from '../../db/schema';
import type { VideoRooms } from '../visits/video';
import type { ReportService } from './report.service';

/**
 * Daily's signature: HMAC-SHA256 of "<X-Webhook-Timestamp>.<body>", with the base64-decoded
 * secret, base64 encoded, in X-Webhook-Signature.
 */
export function verifyDailySignature(
  secret: string,
  timestamp: string | undefined,
  body: string,
  signature: string | undefined,
): boolean {
  if (!timestamp || !signature) return false;
  const expected = createHmac('sha256', Buffer.from(secret, 'base64'))
    .update(`${timestamp}.${body}`)
    .digest();
  const given = Buffer.from(signature, 'base64');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

interface DailyEvent {
  id?: string;
  type?: string;
  payload?: { id?: string; room_name?: string; status?: string };
  test?: string;
}

/**
 * POST /v1/webhooks/daily — Daily tells us a call's transcript is ready. We download it and the
 * report's draft starts. Set up in Daily with the events transcript.ready-to-download (and, for
 * the logs, transcript.error and recording.ready-to-download), and our DAILY_WEBHOOK_SECRET as
 * `hmac`.
 */
export function dailyWebhookRouter(deps: {
  db: NodePgDatabase<ConsultationSchema>;
  video: VideoRooms;
  reports: ReportService;
  logger: Logger;
  secret: string | undefined;
}): Router {
  const router = Router();
  router.post('/v1/webhooks/daily', async (req, res) => {
    if (!deps.secret)
      throw new AppError(503, 'webhook_not_configured', 'DAILY_WEBHOOK_SECRET is not set');
    const raw = req.rawBody?.toString('utf8') ?? JSON.stringify(req.body);
    const ok =
      verifyDailySignature(
        deps.secret,
        req.header('x-webhook-timestamp'),
        raw,
        req.header('x-webhook-signature'),
      ) ||
      verifyDailySignature(
        deps.secret,
        req.header('x-webhook-timestamp'),
        JSON.stringify(req.body),
        req.header('x-webhook-signature'),
      );
    if (!ok) throw new AppError(401, 'invalid_signature', 'Webhook signature does not match');

    const event = req.body as DailyEvent;
    // Daily's check when the webhook is created.
    if (event.test) return void res.json({ ok: true });
    if (!event.id || !event.type) return void res.json({ ignored: true });
    const seen = await deps.db.query.processedEvents.findFirst({
      where: eq(processedEvents.eventId, event.id),
    });
    if (seen) return void res.json({ duplicate: true });

    if (
      event.type === 'transcript.ready-to-download' &&
      event.payload?.id &&
      event.payload.room_name
    ) {
      const booking = await deps.db.query.bookings.findFirst({
        where: eq(bookings.roomName, event.payload.room_name),
      });
      if (!booking) {
        deps.logger.warn({ room: event.payload.room_name }, 'Transcript for an unknown room');
      } else {
        // A failure here answers 5xx, so Daily tries again.
        const text = await deps.video.transcriptText(event.payload.id);
        await deps.reports.receiveTranscript(booking.id, text, 'daily', event.payload.id);
      }
    } else {
      deps.logger.info({ type: event.type, room: event.payload?.room_name }, 'Daily event');
    }
    await deps.db
      .insert(processedEvents)
      .values({ eventId: event.id, type: `daily.${event.type}` })
      .onConflictDoNothing();
    res.json({ ok: true });
  });
  return router;
}
