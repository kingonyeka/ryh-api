import { Router, type Request } from 'express';
import {
  authenticate,
  getPrincipal,
  optionalAuthenticate,
  requireActorType,
  requirePermission,
  type TokenVerifier,
} from '@ryh/auth';
import { AppError, parse } from '@ryh/http';
import { idParams } from '../booking/booking.schemas';
import type { BookingAccess } from '../booking/booking.service';
import {
  cancelBody,
  checkInBody,
  dayQuery,
  feedParams,
  rescheduleBody,
  roomParams,
  runningLateBody,
  staffCancelBody,
  staffRescheduleBody,
} from './visit.schemas';
import type { VisitService } from './visit.service';

const accessOf = (req: Request): BookingAccess => {
  const principal = req.auth;
  if (principal && principal.type !== 'client') {
    throw new AppError(403, 'forbidden', 'Staff use the admin endpoints', undefined);
  }
  const guestToken = req.header('x-booking-token')?.trim();
  return { userId: principal?.id, guestToken: guestToken || undefined };
};

/** The visit: waiting room, call, reschedule/cancel, calendar feed; Dr. Dieter's side. */
export function visitRouter(
  verifier: TokenVerifier,
  visits: VisitService,
  options: { fakeVideo: boolean },
): Router {
  const router = Router();
  const anyone = optionalAuthenticate(verifier);
  const member = [authenticate(verifier), requireActorType('client')];

  /** GET /v1/bookings/:id/visit — the waiting room (poll until `admitted`). */
  router.get('/v1/bookings/:id/visit', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.visit(id, accessOf(req)));
  });

  /** POST /v1/bookings/:id/visit/check-in — "I'm here". */
  router.post('/v1/bookings/:id/visit/check-in', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.checkIn(id, accessOf(req), parse(checkInBody, req.body ?? {})));
  });

  /** POST /v1/bookings/:id/visit/join — the room and a personal token (once admitted). */
  router.post('/v1/bookings/:id/visit/join', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.join(id, accessOf(req)));
  });

  /** POST /v1/bookings/:id/reschedule — until 24 hours before, twice. */
  router.post('/v1/bookings/:id/reschedule', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const { startsAt } = parse(rescheduleBody, req.body);
    res.json(await visits.reschedule(id, accessOf(req), startsAt));
  });

  /** POST /v1/bookings/:id/cancel — until 24 hours before; refunded in full. */
  router.post('/v1/bookings/:id/cancel', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.cancel(id, accessOf(req), parse(cancelBody, req.body ?? {})));
  });

  /** POST /v1/bookings/calendar-feed — "Subscribe in your calendar" (a new link each time). */
  router.post('/v1/bookings/calendar-feed', ...member, async (req, res) => {
    res.status(201).json(await visits.rotateFeed(getPrincipal(req).id));
  });

  /** GET /v1/calendar/<token>.ics — the feed calendars subscribe to (no sign-in: the link is the key). */
  router.get('/v1/calendar/:token', async (req, res) => {
    const { token } = parse(feedParams, req.params);
    res
      .type('text/calendar; charset=utf-8')
      .set('Cache-Control', 'private, max-age=900')
      .send(await visits.feed(token));
  });

  // ── staff ──────────────────────────────────────────────────────────────────────────────────
  const staff = [authenticate(verifier), requireActorType('staff')];
  const conduct = [...staff, requirePermission('visits:conduct')];

  /** GET /v1/admin/visits?date=YYYY-MM-DD — Dr. Dieter's day, with who is waiting. */
  router.get(
    '/v1/admin/visits',
    ...staff,
    requirePermission('consultations:read'),
    async (req, res) => {
      res.json(await visits.day(parse(dayQuery, req.query).date));
    },
  );

  router.post('/v1/admin/visits/:id/join', ...conduct, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const principal = getPrincipal(req);
    res.json(
      await visits.clinicianJoin(id, {
        staffId: principal.id,
        name: principal.name ?? 'Dr. Dieter',
      }),
    );
  });

  router.post('/v1/admin/visits/:id/admit', ...conduct, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.admit(id));
  });

  router.post('/v1/admin/visits/:id/running-late', ...conduct, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.runningLate(id, parse(runningLateBody, req.body).minutes));
  });

  router.post('/v1/admin/visits/:id/complete', ...conduct, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.complete(id));
  });

  router.post('/v1/admin/visits/:id/no-show', ...conduct, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await visits.noShow(id));
  });

  /** Staff override: move any time (inside 24 hours too, no limit). */
  router.post(
    '/v1/admin/bookings/:id/reschedule',
    ...staff,
    requirePermission('consultations:manage'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      const body = parse(staffRescheduleBody, req.body);
      res.json(
        await visits.reschedule(id, { asStaff: true }, body.startsAt, {
          staffId: getPrincipal(req).id,
          reason: body.reason,
        }),
      );
    },
  );

  /** Staff override: cancel any time, refund or not (refund needs orders:refund). */
  router.post(
    '/v1/admin/bookings/:id/cancel',
    ...staff,
    requirePermission('consultations:manage'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      const body = parse(staffCancelBody, req.body);
      const principal = getPrincipal(req);
      if (body.refund && !principal.permissions.has('orders:refund')) {
        throw new AppError(403, 'forbidden', 'Refunds need the orders:refund permission');
      }
      res.json(
        await visits.cancel(
          id,
          { asStaff: true },
          { reason: body.reason },
          { staffId: principal.id, refund: body.refund },
        ),
      );
    },
  );

  /** Local only: what the fake video provider's room link opens. */
  if (options.fakeVideo) {
    router.get('/v1/consultations/dev-room/:name', (req, res) => {
      const { name } = parse(roomParams, req.params);
      res
        .type('html')
        .send(
          `<!doctype html><title>Test video room</title><body style="font:16px system-ui;padding:40px"><h1>Test video room</h1><p>Room <code>${name}</code>. With VIDEO_PROVIDER=daily this is a Daily.co call.</p></body>`,
        );
    });
  }

  return router;
}
