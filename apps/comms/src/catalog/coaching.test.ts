import type { Contact } from '../db/schema';
import { randomUUID } from 'node:crypto';
import { buildCatalog } from './index';

const catalog = buildCatalog();
const context = { appUrl: 'https://app.reclaim.test' };
const userId = randomUUID();
const contact = {
  userId,
  fullName: 'Tolu Adebayo',
  email: 'tolu@example.com',
  phone: '+15550100',
} as unknown as Contact;

const enrolment = {
  enrolmentId: randomUUID(),
  userId,
  email: 'tolu@example.com',
  fullName: 'Tolu Adebayo',
  programTitle: '12-Week Metabolic Reset',
  cohortId: randomUUID(),
  cohortName: 'January cohort',
  startsOn: '2027-01-11',
  timeZone: 'America/New_York',
  schedule: 'Tuesdays · 7:00 PM ET',
  firstClassAt: '2027-01-13T00:00:00.000Z',
  welcomeCallAt: '2027-01-09T16:00:00.000Z',
  classCount: 12,
};
const klass = {
  userId,
  sessionId: randomUUID(),
  cohortId: randomUUID(),
  week: 3,
  title: 'Meal timing & cravings',
  startsAt: '2027-01-27T00:00:00.000Z',
  minutes: 60,
  timeZone: 'America/New_York',
};

function render(
  eventType: string,
  payload: Record<string, unknown>,
  who: 'member' | 'guest' = 'member',
) {
  const definition = catalog.get(eventType);
  if (!definition) throw new Error(`No notification for ${eventType}`);
  const recipient = definition.recipient(payload, who === 'member' ? contact : undefined);
  if (!recipient) throw new Error('No recipient');
  return { recipient, rendered: definition.render(payload, recipient, context), definition };
}

describe('coaching notifications', () => {
  it("says you're in, with the cohort details", () => {
    const { rendered, definition } = render('coaching.enrolment.confirmed.v1', enrolment);
    expect(definition.category).toBeNull();
    expect(rendered.email!.subject).toBe("You're in: 12-Week Metabolic Reset, January cohort");
    expect(rendered.email!.text).toContain('Tuesdays · 7:00 PM ET');
    expect(rendered.email!.text).toContain('Mon, Jan 11, 2027');
  });

  it('reaches a guest by the email they paid with', () => {
    const guest = {
      ...enrolment,
      userId: null,
      email: 'guest@example.com',
      fullName: 'Grace Guest',
      welcomeCallAt: null,
      schedule: null,
    };
    const { recipient, rendered } = render('coaching.enrolment.confirmed.v1', guest, 'guest');
    expect(recipient).toMatchObject({ email: 'guest@example.com', fullName: 'Grace Guest' });
    expect(rendered.email!.text).toContain('Sign in with this email address');
    const nobody = catalog
      .get('coaching.enrolment.confirmed.v1')!
      .recipient({ ...guest, email: null }, undefined);
    expect(nobody).toBeUndefined();
  });

  it('covers paused, resumed and ended places', () => {
    expect(render('coaching.enrolment.paused.v1', enrolment).rendered.email!.subject).toContain(
      'paused',
    );
    expect(render('coaching.enrolment.resumed.v1', enrolment).rendered.email!.subject).toContain(
      'Welcome back',
    );
    const refunded = render('coaching.enrolment.cancelled.v1', {
      ...enrolment,
      status: 'refunded',
    });
    expect(refunded.rendered.email!.text).toContain('refunded');
    expect(
      render('coaching.enrolment.cancelled.v1', { ...enrolment, status: 'cancelled' }).rendered
        .email!.text,
    ).not.toContain('refunded');
  });

  it('reminds the day before (email) and an hour before (email and text)', () => {
    const day = render('coaching.class.reminder.v1', { ...klass, when: 'day' });
    expect(day.definition.category).toBe('courseUpdates');
    expect(day.rendered.email!.subject).toBe(
      'Live class tomorrow: Week 3 · Meal timing & cravings',
    );
    expect(day.rendered.sms).toBeUndefined();
    const hour = render('coaching.class.reminder.v1', {
      ...klass,
      when: 'hour',
      week: 0,
      title: 'Welcome call',
    });
    expect(hour.rendered.email!.subject).toBe('Live class in an hour: Welcome call');
    expect(hour.rendered.sms).toContain('starts in an hour');
  });

  it('sends a new calendar invite when a class moves, and a cancellation', () => {
    const moved = render('coaching.class.rescheduled.v1', {
      ...klass,
      previousStartsAt: '2027-01-26T00:00:00.000Z',
    });
    const ics = Buffer.from(
      moved.rendered.email!.attachments![0]!.contentBase64,
      'base64',
    ).toString();
    expect(ics).toContain('METHOD:PUBLISH');
    expect(moved.rendered.email!.text).toContain('has moved from');
    const cancelled = render('coaching.class.cancelled.v1', {
      ...klass,
      reason: 'Dr. Dieter is unwell',
    });
    const cancelIcs = Buffer.from(
      cancelled.rendered.email!.attachments![0]!.contentBase64,
      'base64',
    ).toString();
    expect(cancelIcs).toContain('METHOD:CANCEL');
    expect(cancelled.rendered.email!.text).toContain('Dr. Dieter is unwell');
    expect(
      render('coaching.class.cancelled.v1', { ...klass, minutes: undefined }).rendered.email!.text,
    ).toContain('cancelled.');
  });

  it("tells members about Dr. Dieter's feedback and the waitlist opening", () => {
    const reviewed = render('coaching.assignment.reviewed.v1', {
      userId,
      enrolmentId: randomUUID(),
      submissionId: randomUUID(),
      week: 3,
      title: 'Track your meal timing',
      reviewerName: 'Dr. Dieter',
    });
    expect(reviewed.rendered.email!.subject).toBe('Dr. Dieter reviewed your Week 3 assignment');
    const opened = render('coaching.waitlist.opened.v1', {
      userId,
      email: null,
      cohortId: randomUUID(),
      cohortName: 'April cohort',
      startsOn: '2027-04-05',
      signupsOpenAt: '2027-03-01T14:00:00.000Z',
      priorityEndsAt: '2027-03-03T14:00:00.000Z',
    });
    expect(opened.rendered.email!.subject).toBe('Sign-ups are open: April cohort');
    expect(opened.rendered.inApp!.link).toBe('/coaching/join');
  });
});
