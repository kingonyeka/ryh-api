import request from 'supertest';
import { buildCatalog } from './catalog';
import { identityNotifications } from './catalog/identity';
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
