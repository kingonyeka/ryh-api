import request from 'supertest';
import { buildCatalog } from './catalog';
import { identityNotifications } from './catalog/identity';
import { commerceNotifications, formatMoney } from './catalog/commerce';
import { profileEmail } from './catalog/consultation';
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
