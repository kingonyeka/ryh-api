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
import {
  adminBookingsQuery,
  availabilityQuery,
  changeTimeBody,
  detailsBody,
  holdBody,
  idParams,
  scheduleBody,
  timeOffBody,
} from './booking.schemas';
import type { AvailabilityService } from './availability.service';
import type { BookingAccess, BookingService } from './booking.service';
import { VISIT_TYPES } from './visit-types';

const BOOKING_HEADER = 'x-booking-token';
const ASSESSMENT_HEADER = 'x-assessment-token';

const accessOf = (req: Request): BookingAccess => {
  const principal = req.auth;
  if (principal && principal.type !== 'client') {
    throw new AppError(403, 'forbidden', 'Staff use the admin endpoints', undefined);
  }
  const guestToken = req.header(BOOKING_HEADER)?.trim();
  return { userId: principal?.id, guestToken: guestToken || undefined };
};

/** Booking a consultation (anyone, guests included) and the schedule (staff). */
export function bookingRouter(
  verifier: TokenVerifier,
  availability: AvailabilityService,
  bookings: BookingService,
): Router {
  const router = Router();
  const anyone = optionalAuthenticate(verifier);

  /** GET /v1/consultations/types — what can be booked (prices: commerce, by productSlug). */
  router.get('/v1/consultations/types', (_req, res) => {
    res.json({
      types: Object.values(VISIT_TYPES).map((t) => ({
        key: t.key,
        name: t.name,
        shortName: t.shortName,
        minutes: t.minutes,
        productSlug: t.productSlug,
        description: t.description,
      })),
    });
  });

  /** GET /v1/consultations/availability?visitType=fit&from=2026-11-23&days=7&timeZone=… */
  router.get('/v1/consultations/availability', async (req, res) => {
    res.json(await availability.week(parse(availabilityQuery, req.query)));
  });

  /** POST /v1/bookings — hold a time for 10 minutes. Guests get a booking token. */
  router.post('/v1/bookings', anyone, async (req, res) => {
    const access = accessOf(req);
    const body = parse(holdBody, req.body);
    const principal = req.auth;
    const result = await bookings.hold(
      { ...body, assessmentToken: req.header(ASSESSMENT_HEADER)?.trim() || undefined },
      { userId: access.userId, fullName: principal?.name, email: principal?.email },
    );
    res.status(201).json({
      booking: result.booking,
      ...(result.guestToken ? { guestToken: result.guestToken } : {}),
    });
  });

  /** GET /v1/bookings — the member's bookings (upcoming and past). */
  router.get(
    '/v1/bookings',
    authenticate(verifier),
    requireActorType('client'),
    async (req, res) => {
      res.json(await bookings.listForUser(getPrincipal(req).id));
    },
  );

  router.get('/v1/bookings/:id', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await bookings.view(await bookings.load(id, accessOf(req))));
  });

  /** PATCH /v1/bookings/:id { startsAt } — "Change" the time while it's held. */
  router.patch('/v1/bookings/:id', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const { startsAt } = parse(changeTimeBody, req.body);
    res.json(await bookings.changeTime(id, accessOf(req), startsAt));
  });

  /** PUT /v1/bookings/:id/details — "Your details". */
  router.put('/v1/bookings/:id/details', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await bookings.setDetails(id, accessOf(req), parse(detailsBody, req.body)));
  });

  /** DELETE /v1/bookings/:id/hold — let the time go ("Back"). */
  router.delete('/v1/bookings/:id/hold', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await bookings.release(id, accessOf(req)));
  });

  // ── staff ──────────────────────────────────────────────────────────────────────────────────
  const staff = [authenticate(verifier), requireActorType('staff')];

  router.get(
    '/v1/admin/bookings',
    ...staff,
    requirePermission('consultations:read'),
    async (req, res) => {
      res.json(await bookings.adminList(parse(adminBookingsQuery, req.query)));
    },
  );

  router.get(
    '/v1/admin/bookings/:id',
    ...staff,
    requirePermission('consultations:read'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      const row = await bookings.load(id, { asStaff: true });
      res.json({ ...(await bookings.view(row)), userId: row.userId });
    },
  );

  /** GET /v1/admin/schedule — Dr. Dieter's weekly hours and time off. */
  router.get(
    '/v1/admin/schedule',
    ...staff,
    requirePermission('consultations:read'),
    async (_req, res) => {
      res.json(await availability.schedule());
    },
  );

  /** PUT /v1/admin/schedule — replace the weekly hours (bookings are kept). */
  router.put(
    '/v1/admin/schedule',
    ...staff,
    requirePermission('clinicians:manage'),
    async (req, res) => {
      res.json(await availability.setSchedule(parse(scheduleBody, req.body)));
    },
  );

  router.post(
    '/v1/admin/schedule/time-off',
    ...staff,
    requirePermission('clinicians:manage'),
    async (req, res) => {
      const body = parse(timeOffBody, req.body);
      res.status(201).json(await availability.addTimeOff(getPrincipal(req).id, body));
    },
  );

  router.delete(
    '/v1/admin/schedule/time-off/:id',
    ...staff,
    requirePermission('clinicians:manage'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      await availability.removeTimeOff(id);
      res.status(204).end();
    },
  );

  return router;
}
