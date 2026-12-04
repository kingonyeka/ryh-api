import request from 'supertest';
import { buildCatalog } from './catalog';
import { identityNotifications } from './catalog/identity';
import { commerceNotifications, formatMoney } from './catalog/commerce';
import { profileEmail, reportPublished } from './catalog/consultation';
import { videoAccessGranted } from './catalog/video';
import {
  bookingCancelled,
  bookingRescheduled,
  visitAdmitted,
  visitMissed,
  visitNoShow,
  visitReminder,
  visitRunningLate,
  bookingConfirmed,
  bookingConflict,
  guestBooked,
  signInCode,
} from './catalog/booking';
import { welcome } from './catalog/identity';
import { calendarInvite, formatVisitTime } from './catalog/templates/calendar';
import { staffNotifications } from './catalog/staff';
import { renderEmail } from './catalog/templates/layout';
import { createTestContext, migrate } from './test/helpers';

const SECRET = 'test-gateway-secret-at-least-32-characters';
const { app, database } = createTestContext();
const gated = createTestContext({ settings: { gatewaySecret: SECRET, corsViaGateway: true } });

beforeAll(() => migrate(database));
afterAll(async () => {
  await database.close();
  await gated.database.close();
});

describe('comms app', () => {
  it('reports ready and answers unknown routes with a problem', async () => {
    expect((await request(app).get('/health/ready')).body.checks).toEqual({ database: 'ok' });
    expect((await request(app).get('/v1/nope')).status).toBe(404);
  });

  it('only serves requests that come through Kong', async () => {
    expect((await request(gated.app).get('/v1/notifications')).body.code).toBe('gateway_required');
    expect((await request(gated.app).get('/health/live')).status).toBe(200);
  });
});

describe('catalog', () => {
  it('refuses two notifications for one event', () => {
    expect(() => buildCatalog([identityNotifications[0]!, identityNotifications[0]!])).toThrow(
      'Two notifications for identity.registration_code.requested.v1',
    );
  });

  it('emails staff by address only (never into a member inbox)', () => {
    const expiresAt = new Date(Date.now() + 72 * 3600_000).toISOString();
    const payload = {
      staffId: 's1',
      fullName: 'Chidi Okafor',
      email: 'chidi@ryh.test',
      invitedByName: 'Lee Owonikoko',
      roles: ['Support'],
      link: 'https://admin.test/auth/accept-invite?token=t',
      expiresAt,
      byName: 'Lee Owonikoko',
    };
    expect(buildCatalog().get('identity.staff.invited.v1')).toBe(staffNotifications[0]);
    for (const definition of staffNotifications) {
      const recipient = definition.recipient(payload, undefined)!;
      expect(recipient).toEqual({ fullName: 'Chidi Okafor', email: 'chidi@ryh.test' });
      const rendered = definition.render(payload, recipient, { appUrl: 'https://app.test' });
      expect(rendered.email?.text).toContain('Hi Chidi');
      expect(rendered.inApp).toBeUndefined();
      expect(rendered.sms).toBeUndefined();
    }
    const invite = staffNotifications[0]!.render(payload, payload, { appUrl: '' });
    expect(invite.email?.text).toContain('as Support');
    expect(invite.email?.text).toContain('expires in 72 hours');
  });

  it('sends receipts, reminders and refunds for commerce', () => {
    const payload = {
      orderId: 'o1',
      reference: 'ORD-7KQ4M2XD',
      userId: 'u1',
      email: 'order@ryh.test',
      currency: 'NGN',
      total: 9_000_000,
      installmentCount: 3,
      lines: [{ name: '12-week program' }],
      amount: 3_000_000,
      receiptNumber: 'RYH-2026-000042',
      installmentNumber: 2,
      nextDueAt: '2027-01-15T10:00:00.000Z',
      dueAt: '2027-01-15T10:00:00.000Z',
      reason: 'Declined',
    };
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56');
    const contact = { userId: 'u1', fullName: 'Lee Owonikoko', email: 'lee@ryh.test' } as never;
    for (const definition of commerceNotifications) {
      expect(definition.category).toBe('paymentsAndReceipts');
      const recipient = definition.recipient(payload, contact)!;
      expect(recipient).toMatchObject({ userId: 'u1', email: 'lee@ryh.test' });
      // No copy of the contact yet: the order's email is used.
      expect(definition.recipient(payload, undefined)).toMatchObject({ email: 'order@ryh.test' });
      const rendered = definition.render(payload, recipient, { appUrl: 'https://app.test' });
      expect(rendered.email?.text).toContain('₦30,000.00');
      expect(rendered.inApp?.link).toBe('/orders/o1');
    }
    const receipt = commerceNotifications[0]!.render(payload, { fullName: 'Lee' }, { appUrl: '' });
    expect(receipt.email?.subject).toBe('Receipt RYH-2026-000042 · ₦30,000.00');
    expect(receipt.email?.text).toContain('installment 2 of 3');
    expect(receipt.email?.text).toContain('January 15, 2027');
    const full = commerceNotifications[0]!.render(
      { ...payload, installmentCount: 1, nextDueAt: null, lines: [{ name: 'A' }, { name: 'B' }] },
      { fullName: 'Lee' },
      { appUrl: '' },
    );
    expect(full.email?.text).toContain('for A and more.');
  });

  it('emails the assessment profile with its PDF, to the address given', () => {
    const payload = {
      assessmentId: 'a1',
      userId: null,
      email: 'guest@ryh.test',
      fullName: 'Tolu Adebayo',
      score: 14,
      maxScore: 32,
      levelTitle: 'Moderate metabolic-weight pattern',
      stage: 'preliminary',
      recommendation: 'Metabolic Reset Fit Consultation',
      attachment: { filename: 'p.pdf', contentType: 'application/pdf', contentBase64: 'JVBERi0=' },
    };
    expect(profileEmail.category).toBeNull();
    const recipient = profileEmail.recipient(payload, undefined)!;
    expect(recipient).toEqual({
      userId: undefined,
      fullName: 'Tolu Adebayo',
      email: 'guest@ryh.test',
    });
    const rendered = profileEmail.render(payload, recipient, { appUrl: 'https://app.test' });
    expect(rendered.email?.subject).toBe('Your Metabolic-Weight Profile');
    expect(rendered.email?.text).toContain('Hi Tolu');
    expect(rendered.email?.text).toContain('(14 of 32)');
    expect(rendered.email?.text).toContain('not been reviewed by a doctor');
    expect(rendered.email?.attachments).toEqual([payload.attachment]);
    const reviewed = profileEmail.render({ ...payload, stage: 'complete' }, recipient, {
      appUrl: '',
    });
    expect(reviewed.email?.text).toContain('Dr. Dieter has reviewed it');
    const member = profileEmail.recipient({ ...payload, userId: 'u1', fullName: '' }, {
      fullName: 'Lee O',
    } as never)!;
    expect(member).toMatchObject({ userId: 'u1', fullName: 'Lee O' });
  });

  it('booking emails: members get "You\'re booked" with a calendar invite; guests get "sign in"', () => {
    const booking = {
      bookingId: 'b1',
      reference: 'BK-7Q2M4X',
      userId: 'u1',
      guest: false,
      fullName: 'Tolu Adebayo',
      email: 'tolu@ryh.test',
      phone: '+15550142290',
      timeZone: 'America/New_York',
      visitName: 'Metabolic Reset Fit Consultation',
      minutes: 30,
      startsAt: '2026-11-24T15:30:00.000Z',
      endsAt: '2026-11-24T16:00:00.000Z',
      clinician: 'Dr. Dieter',
      orderId: 'o1',
      amount: 14900,
      currency: 'USD' as const,
    };
    expect(formatVisitTime(booking.startsAt, 'America/New_York')).toBe(
      'Tue, Nov 24 · 10:30 AM EST',
    );
    expect(formatVisitTime(booking.startsAt, 'Not/AZone')).toBe('Tue, Nov 24 · 10:30 AM EST');
    expect(bookingConfirmed.recipient({ ...booking, guest: true }, undefined)).toBeUndefined();
    const member = bookingConfirmed.recipient(booking, undefined)!;
    const confirmed = bookingConfirmed.render(booking, member, { appUrl: 'https://app.test' });
    expect(confirmed.email?.subject).toBe("You're booked: Tue, Nov 24 · 10:30 AM EST");
    expect(confirmed.email?.text).toContain('Paid: $149.00');
    expect(confirmed.email?.html).toContain('Booking summary');
    expect(confirmed.sms).toContain('Tue, Nov 24');
    const ics = Buffer.from(confirmed.email!.attachments![0]!.contentBase64, 'base64').toString();
    expect(ics).toContain('DTSTART:20261124T153000Z');
    expect(ics).toContain('SUMMARY:Metabolic Reset Fit Consultation with Dr. Dieter');

    const conflict = bookingConflict.render({ ...booking, reason: 'time_taken' }, member, {
      appUrl: '',
    });
    expect(conflict.email?.subject).toBe('We need to find you a new time');
    expect(bookingConflict.recipient({ ...booking, email: null }, undefined)).toBeUndefined();
    const cancelled = bookingCancelled.render({ ...booking, reason: 'refunded' }, member, {
      appUrl: '',
    });
    expect(cancelled.email?.text).toContain('You are refunded in full');
    expect(
      Buffer.from(cancelled.email!.attachments![0]!.contentBase64, 'base64').toString(),
    ).toContain('STATUS:CANCELLED');
    expect(
      bookingCancelled.recipient({ ...booking, userId: null, email: null }, undefined),
    ).toBeUndefined();

    // Reschedules, reminders and the visit itself.
    const ctx = { appUrl: 'https://app.test' };
    const moved = bookingRescheduled.render(
      { ...booking, sequence: 1, previousStartsAt: '2026-11-23T15:30:00.000Z' },
      member,
      ctx,
    );
    expect(moved.email?.subject).toBe('New time: Tue, Nov 24 · 10:30 AM EST');
    expect(moved.email?.text).toContain('it was Mon, Nov 23');
    expect(Buffer.from(moved.email!.attachments![0]!.contentBase64, 'base64').toString()).toContain(
      'SEQUENCE:1',
    );
    expect(bookingRescheduled.render(booking, member, ctx).email?.text).not.toContain('it was');
    expect(
      bookingRescheduled.recipient({ ...booking, userId: null, email: null }, undefined),
    ).toBeUndefined();
    expect(bookingRescheduled.recipient({ ...booking, userId: null }, undefined)?.email).toBe(
      'tolu@ryh.test',
    );
    expect(visitReminder.render({ ...booking, when: 'day' }, member, ctx).email?.subject).toBe(
      'Tomorrow: Metabolic Reset Fit Consultation at Tue, Nov 24 · 10:30 AM EST',
    );
    const hour = visitReminder.render({ ...booking, when: 'hour' }, member, ctx);
    expect(hour.email?.subject).toBe('Starting soon: Metabolic Reset Fit Consultation');
    expect(hour.inApp?.title).toBe('Starting in an hour');
    const late = visitRunningLate.render({ ...booking, runningLateMinutes: 10 }, member, ctx);
    expect(late.sms).toContain('about 10 minutes late');
    expect(late.email?.subject).toBe('Dr. Dieter is running about 10 minutes late');
    expect(visitAdmitted.render(booking, member, ctx).sms).toContain('ready for you');
    expect(visitNoShow.render(booking, member, ctx).email?.subject).toBe('We missed you today');
    expect(visitMissed.render(booking, member, ctx).email?.text).toContain("that's on us");
    const report = {
      reportId: 'r1',
      bookingId: 'b1',
      userId: 'u1',
      email: 'tolu@ryh.test',
      fullName: 'Tolu A',
      visitName: 'Fit Consultation',
    };
    const ready = reportPublished.render(report, member, ctx);
    expect(ready.email?.subject).toBe('Your consultation report is ready');
    expect(ready.email?.text).toContain('https://app.test/reports/r1');
    expect(
      reportPublished.recipient({ ...report, userId: null, email: null }, undefined),
    ).toBeUndefined();
    expect(reportPublished.recipient({ ...report, fullName: null }, undefined)?.email).toBe(
      'tolu@ryh.test',
    );
    const video = {
      userId: 'u1',
      videoId: 'v1',
      slug: 'metabolism-masterclass',
      title: 'Metabolism Masterclass',
      source: 'purchase' as const,
    };
    const bought = videoAccessGranted.render(video, member, ctx);
    expect(bought.email?.subject).toBe('Your video is ready: Metabolism Masterclass');
    expect(bought.email?.text).toContain('https://app.test/videos/metabolism-masterclass');
    expect(bought.email?.text).toContain('thanks for your purchase');
    expect(
      videoAccessGranted.render({ ...video, source: 'grant' }, member, ctx).email?.text,
    ).toContain('the care team has added');
    expect(videoAccessGranted.recipient(video, undefined)).toBeUndefined();
    expect(
      videoAccessGranted.recipient(video, {
        userId: 'u1',
        email: 'a@b.test',
        fullName: 'Tolu A',
      } as never)?.email,
    ).toBe('a@b.test');
    expect(
      bookingCancelled.render(
        { ...booking, reason: 'member_cancelled', refund: false },
        member,
        ctx,
      ).email?.text,
    ).not.toContain('refunded');

    const provisioned = {
      userId: 'u2',
      fullName: 'Tolu Adebayo',
      email: 'guest@ryh.test',
      newAccount: true,
      orderId: 'o2',
      orderReference: 'ORD-ABC',
      total: 14900,
      currency: 'USD' as const,
      lines: [
        {
          kind: 'consultation',
          name: 'Metabolic Reset Fit Consultation',
          metadata: {
            bookingId: 'b2',
            startsAt: booking.startsAt,
            timeZone: 'Africa/Lagos',
            durationMinutes: '30',
          },
        },
      ],
      link: 'https://app.test/auth/booking-link?token=abc',
      expiresAt: '2026-11-25T15:30:00.000Z',
    };
    const guest = guestBooked.render(provisioned, guestBooked.recipient(provisioned, undefined)!, {
      appUrl: '',
    });
    expect(guest.email?.subject).toBe("You're booked — sign in to your Reclaim dashboard");
    expect(guest.email?.text).toContain(
      'Sign in securely: https://app.test/auth/booking-link?token=abc',
    );
    expect(guest.email?.text).toContain('When: Tue, Nov 24 · 4:30 PM GMT+1');
    expect(guest.email?.attachments).toHaveLength(1);
    const course = guestBooked.render(
      {
        ...provisioned,
        total: null,
        lines: [{ kind: 'other', name: 'Complete Course', metadata: {} }],
      },
      { fullName: 'Tolu' },
      { appUrl: '' },
    );
    expect(course.email?.subject).toBe('Payment received — sign in to your Reclaim dashboard');
    expect(course.email?.attachments).toBeUndefined();

    const sms = signInCode.render(
      {
        userId: 'u2',
        fullName: 'Tolu',
        channel: 'sms',
        email: null,
        phone: '+1555',
        code: '482017',
      },
      { fullName: 'Tolu' },
      { appUrl: '' },
    );
    expect(sms.sms).toContain('482017');
    expect(
      signInCode.recipient(
        { userId: 'u', fullName: 'T', channel: 'email', email: 'a@b.co', phone: '+1', code: '1' },
        undefined,
      ),
    ).toMatchObject({ email: 'a@b.co', phone: null });

    // Guests who just paid don't also get the generic welcome email.
    const welcomed = welcome.render(
      { userId: 'u2', fullName: 'Tolu', email: 'g@ryh.test', source: 'guest_checkout' },
      { fullName: 'Tolu' },
      { appUrl: '' },
    );
    expect(welcomed.email).toBeUndefined();
    expect(welcomed.inApp).toBeDefined();
    expect(
      calendarInvite({
        ...{
          uid: 'x',
          title: 'a;b,c',
          description: 'x'.repeat(200),
          startsAt: booking.startsAt,
          endsAt: booking.endsAt,
        },
      }),
    ).toContain('SUMMARY:a\\;b\\,c');
  });

  it('renders plain-text versions of every email', () => {
    const { text, html } = renderEmail({
      preheader: 'p',
      heading: 'Heading',
      paragraphs: ['One', "It's <safe>"],
      code: '123456',
      button: { label: 'Go', url: 'https://x.test/?a=1&b=2' },
      footnote: 'Small print',
    });
    expect(text).toBe(
      "Heading\n\nOne\n\nIt's <safe>\n\n123456\n\nGo: https://x.test/?a=1&b=2\n\nSmall print\n\nReclaim Your Health · Questions? Message your consultation team.",
    );
    expect(html).toContain('It&#39;s &lt;safe&gt;');
    expect(html).toContain('href="https://x.test/?a=1&amp;b=2"');
  });
});
