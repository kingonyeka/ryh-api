import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { DEFAULT_CHANNELS } from '@ryh/events';
import { identityNotifications } from '../../catalog/identity';
import { defineNotification } from '../../catalog/types';
import { contacts, deliveries, notificationSettings, notifications } from '../../db/schema';
import { createTestContext, eventOf, inMinutes, migrate } from '../../test/helpers';

/** Made-up notifications with categories, to test settings and quiet hours. */
const reportReady = defineNotification<{ userId: string }>({
  key: 'test.report_ready',
  eventType: 'consultation.report.ready.v1',
  category: 'reportsAndResults',
  recipient: (p, contact) =>
    contact && {
      userId: p.userId,
      fullName: contact.fullName,
      email: contact.email,
      phone: contact.phone,
    },
  render: () => ({
    email: { subject: 'Report ready', html: '<p>Ready</p>', text: 'Ready' },
    sms: 'Your report is ready',
    inApp: { title: 'Your consultation report is ready', body: 'Reviewed by your consultant.' },
  }),
});
const visitReminder = defineNotification<{ userId: string }>({
  ...reportReady,
  key: 'test.visit_reminder',
  eventType: 'consultation.visit.reminder.v1',
  category: 'visitReminders',
} as never);

const { database, db, intake, dispatcher, fake } = createTestContext({
  definitions: [...identityNotifications, reportReady, visitReminder],
});

beforeAll(() => migrate(database));
afterAll(() => database.close());

const deliveriesFor = (eventId: string) =>
  db.query.deliveries.findMany({ where: eq(deliveries.eventId, eventId) });

async function member(timeZone = 'America/New_York') {
  const userId = randomUUID();
  await intake.handle(
    eventOf('identity.user.registered.v1', {
      userId,
      fullName: 'Tolu Adebayo',
      email: `tolu.${userId.slice(0, 8)}@example.com`,
      phone: '+15550142290',
    }),
  );
  await db.update(contacts).set({ timeZone }).where(eq(contacts.userId, userId));
  return userId;
}

describe('identity notifications', () => {
  it('sends the sign-up code by email and SMS, then clears the code from the database', async () => {
    const event = eventOf('identity.registration_code.requested.v1', {
      registrationId: randomUUID(),
      fullName: 'Tolu <b>Adebayo</b>',
      email: 'new.member@example.com',
      phone: '+15550100001',
      code: '048216',
      expiresAt: inMinutes(10),
    });
    expect(await intake.handle(event)).toBe('queued');
    expect(await intake.handle(event)).toBe('duplicate');

    await dispatcher.dispatchBatch();
    const email = fake.emails.find((m) => m.to === 'new.member@example.com')!;
    expect(email.subject).toBe('048216 is your Reclaim Your Health code');
    expect(email.html).toContain('Tolu &lt;b&gt;Adebayo&lt;/b&gt;'.split(' ')[0]);
    expect(email.html).not.toContain('<b>Adebayo');
    expect(email.text).toContain('048216');
    expect(fake.texts.find((m) => m.to === '+15550100001')!.body).toMatch(
      /^048216 is your Reclaim Your Health code\. It expires in 10 minutes/,
    );

    const rows = await deliveriesFor(event.id);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ status: 'sent', content: null, attempts: 1 });
      expect(row.providerMessageId).toMatch(/^msg-/);
    }
  });

  it('welcomes a new member by email and in-app, and keeps their contact details', async () => {
    const userId = await member();
    const contact = await db.query.contacts.findFirst({ where: eq(contacts.userId, userId) });
    expect(contact).toMatchObject({ fullName: 'Tolu Adebayo', phone: '+15550142290' });

    const inbox = await db.query.notifications.findMany({
      where: eq(notifications.userId, userId),
    });
    expect(inbox.map((n) => n.title)).toEqual(['Welcome to Reclaim Your Health']);
    await dispatcher.dispatchBatch();
    expect(
      fake.emails.some((m) => m.to === contact!.email && m.subject.startsWith('Welcome')),
    ).toBe(true);
  });

  it('sends sign-in links, reset links and password-changed alerts', async () => {
    const userId = await member();
    const contact = (await db.query.contacts.findFirst({ where: eq(contacts.userId, userId) }))!;
    const link = {
      userId,
      fullName: 'Tolu',
      email: contact.email,
      link: 'http://localhost:3000/x?token=t',
      expiresAt: inMinutes(15),
    };
    await intake.handle(eventOf('identity.magic_link.requested.v1', link));
    await intake.handle(
      eventOf('identity.password_reset.requested.v1', { ...link, expiresAt: inMinutes(30) }),
    );
    // Old password-reset events may lack the email: comms uses its own copy.
    await intake.handle(eventOf('identity.password.changed.v1', { userId }));
    await dispatcher.dispatchBatch();

    const subjects = fake.emails.filter((m) => m.to === contact.email).map((m) => m.subject);
    expect(subjects).toEqual(
      expect.arrayContaining([
        'Your sign-in link',
        'Reset your password',
        'Your password was changed',
      ]),
    );
    expect(fake.emails.find((m) => m.subject === 'Your sign-in link')!.html).toContain(
      'http://localhost:3000/x?token=t',
    );
    const inbox = await db.query.notifications.findMany({
      where: eq(notifications.userId, userId),
    });
    expect(inbox.map((n) => n.title)).toContain('Password updated');
  });

  it('sends change codes to the new address and warns the old email after the change', async () => {
    const userId = await member();
    const old = (await db.query.contacts.findFirst({ where: eq(contacts.userId, userId) }))!.email!;
    const code = { userId, fullName: 'Tolu Adebayo', code: '112233', expiresAt: inMinutes(10) };

    await intake.handle(
      eventOf('identity.contact_change_code.requested.v1', {
        ...code,
        channel: 'email',
        destination: 'next@example.com',
      }),
    );
    await intake.handle(
      eventOf('identity.contact_change_code.requested.v1', {
        ...code,
        channel: 'sms',
        destination: '+15550109999',
      }),
    );
    const changed = eventOf('identity.contact.changed.v1', {
      userId,
      fullName: 'Tolu Adebayo',
      kind: 'email',
      oldValue: old,
      newValue: 'next@example.com',
    });
    await intake.handle(changed);
    await intake.handle(
      eventOf('identity.contact.changed.v1', {
        userId,
        fullName: 'Tolu Adebayo',
        kind: 'phone',
        oldValue: null,
        newValue: '+15550109999',
      }),
    );
    await dispatcher.dispatchBatch();

    expect(fake.emails.find((m) => m.to === 'next@example.com')!.subject).toBe(
      '112233 is your code to confirm this email',
    );
    expect(fake.texts.find((m) => m.to === '+15550109999')!.body).toContain('112233');
    expect(fake.emails.filter((m) => m.to === old).map((m) => m.subject)).toContain(
      'Your email address was changed',
    );
    expect(await db.query.contacts.findFirst({ where: eq(contacts.userId, userId) })).toMatchObject(
      {
        email: 'next@example.com',
        phone: '+15550109999',
      },
    );
  });

  it('keeps names, time zone and notification settings in step with identity', async () => {
    const userId = await member();
    await intake.handle(
      eventOf('identity.user.updated.v1', {
        userId,
        fullName: 'Tolulope A',
        timeZone: 'Africa/Lagos',
      }),
    );
    await intake.handle(
      eventOf('identity.notification_preferences.updated.v1', {
        userId,
        channels: { ...DEFAULT_CHANNELS, newsAndOffers: { email: true, sms: false, inApp: true } },
        quietHours: { enabled: false, start: '21:00', end: '07:00' },
        timeZone: 'Europe/London',
      }),
    );
    expect(await db.query.contacts.findFirst({ where: eq(contacts.userId, userId) })).toMatchObject(
      {
        fullName: 'Tolulope A',
        timeZone: 'Europe/London',
      },
    );
    const settings = await db.query.notificationSettings.findFirst({
      where: eq(notificationSettings.userId, userId),
    });
    expect(settings!.channels.newsAndOffers.email).toBe(true);

    // Updates for a member comms hasn't seen yet create the record.
    const stranger = randomUUID();
    await intake.handle(eventOf('identity.user.updated.v1', { userId: stranger }));
    await intake.handle(
      eventOf('identity.contact.changed.v1', {
        userId: stranger,
        kind: 'phone',
        newValue: '+15550100002',
      }),
    );
    expect(
      await db.query.contacts.findFirst({ where: eq(contacts.userId, stranger) }),
    ).toMatchObject({
      phone: '+15550100002',
    });
  });

  it('records events it has no notification for', async () => {
    expect(await intake.handle(eventOf('video.completed.v1', { userId: randomUUID() }))).toBe(
      'no_notification',
    );
  });
});

describe('notification settings and quiet hours', () => {
  const quietAllDay = { enabled: true, start: '00:00', end: '23:59' };

  it('uses the defaults for members without saved settings', async () => {
    const userId = await member();
    const event = eventOf('consultation.report.ready.v1', { userId });
    await intake.handle(event);
    const byChannel = Object.fromEntries(
      (await deliveriesFor(event.id)).map((d) => [d.channel, d.status]),
    );
    // reportsAndResults default: email on, SMS off, in-app on.
    expect(byChannel).toEqual({ email: 'pending', sms: 'skipped' });
    expect(
      await db.query.notifications.findFirst({ where: eq(notifications.eventId, event.id) }),
    ).toBeDefined();
  });

  it('follows saved settings, holds texts during quiet hours, and always emails required ones', async () => {
    const userId = await member();
    await db.insert(notificationSettings).values({
      userId,
      channels: {
        ...DEFAULT_CHANNELS,
        reportsAndResults: { email: false, sms: true, inApp: false },
        visitReminders: { email: false, sms: true, inApp: true },
      },
      quietHours: quietAllDay,
    });

    const report = eventOf('consultation.report.ready.v1', { userId });
    await intake.handle(report);
    const rows = await deliveriesFor(report.id);
    expect(rows.find((d) => d.channel === 'email')!.status).toBe('skipped');
    const sms = rows.find((d) => d.channel === 'sms')!;
    expect(sms.status).toBe('pending');
    expect(sms.sendAfter.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(
      await db.query.notifications.findFirst({ where: eq(notifications.eventId, report.id) }),
    ).toBeUndefined();

    const reminder = eventOf('consultation.visit.reminder.v1', { userId });
    await intake.handle(reminder);
    const reminderRows = await deliveriesFor(reminder.id);
    expect(reminderRows.find((d) => d.channel === 'email')!.status).toBe('pending'); // required
    expect(reminderRows.find((d) => d.channel === 'sms')!.sendAfter.getTime()).toBeLessThanOrEqual(
      Date.now() + 1000,
    ); // visit reminders ignore quiet hours
  });

  it('skips notifications with nobody to send to', async () => {
    expect(
      await intake.handle(eventOf('consultation.report.ready.v1', { userId: randomUUID() })),
    ).toBe('no_recipient');
  });

  it('ignores the email channel when the member has no email', async () => {
    const userId = await member();
    await db.update(contacts).set({ email: null }).where(eq(contacts.userId, userId));
    const event = eventOf('consultation.report.ready.v1', { userId });
    await intake.handle(event);
    expect(
      await db.query.deliveries.findFirst({
        where: and(eq(deliveries.eventId, event.id), eq(deliveries.channel, 'email')),
      }),
    ).toBeUndefined();
  });
});
