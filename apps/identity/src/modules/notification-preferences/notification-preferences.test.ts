import request from 'supertest';
import { IdentityEvents } from '../../shared/events';
import { createMember, createTestContext, latestEvent, migrate } from '../../test/helpers';
import { DEFAULT_CHANNELS } from './notification-preferences.schemas';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

const PATH = '/v1/account/notification-preferences';

async function member() {
  const { user } = await createMember(db);
  const token = auth.signer.sign({ id: user.id, type: 'client', permissions: [] }).token;
  return { user, headers: { Authorization: `Bearer ${token}` } };
}

describe('notification preferences', () => {
  it('starts with the defaults from the design', async () => {
    const { headers } = await member();
    const res = await request(app).get(PATH).set(headers);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      channels: DEFAULT_CHANNELS,
      required: ['visitReminders', 'paymentsAndReceipts'],
      quietHours: { enabled: true, start: '21:00', end: '07:00' },
      timeZone: 'America/New_York',
      isDefault: true,
    });
  });

  it('saves only what changed, keeps the rest, and tells the comms service', async () => {
    const { user, headers } = await member();
    const res = await request(app)
      .put(PATH)
      .set(headers)
      .send({
        channels: { newsAndOffers: { email: true, sms: false, inApp: true } },
        quietHours: { enabled: false },
      });

    expect(res.status).toBe(200);
    expect(res.body.isDefault).toBe(false);
    expect(res.body.channels.newsAndOffers).toEqual({ email: true, sms: false, inApp: true });
    expect(res.body.channels.visitReminders).toEqual(DEFAULT_CHANNELS.visitReminders);
    expect(res.body.quietHours).toEqual({ enabled: false, start: '21:00', end: '07:00' });

    const event = await latestEvent(db, IdentityEvents.notificationPreferencesUpdated, {
      userId: user.id,
    });
    expect(event).toMatchObject({ timeZone: 'America/New_York' });

    const again = await request(app)
      .put(PATH)
      .set(headers)
      .send({ quietHours: { enabled: true, start: '22:30', end: '06:00' } });
    expect(again.body.channels.newsAndOffers.email).toBe(true);
    expect(again.body.quietHours).toEqual({ enabled: true, start: '22:30', end: '06:00' });
  });

  it('keeps email on for required notifications', async () => {
    const { headers } = await member();
    const res = await request(app)
      .put(PATH)
      .set(headers)
      .send({ channels: { paymentsAndReceipts: { email: false, sms: true, inApp: true } } });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].field).toBe('channels.paymentsAndReceipts.email');

    const smsOff = await request(app)
      .put(PATH)
      .set(headers)
      .send({ channels: { visitReminders: { email: true, sms: false, inApp: false } } });
    expect(smsOff.body.channels.visitReminders).toEqual({ email: true, sms: false, inApp: false });
  });

  it('rejects unknown rows and bad times', async () => {
    const { headers } = await member();
    const put = (body: object) => request(app).put(PATH).set(headers).send(body);
    expect(
      (await put({ channels: { pizza: { email: true, sms: true, inApp: true } } })).status,
    ).toBe(400);
    expect((await put({ quietHours: { enabled: true, start: '9pm' } })).status).toBe(400);
  });

  it('resets to the defaults', async () => {
    const { headers } = await member();
    await request(app)
      .put(PATH)
      .set(headers)
      .send({ channels: { courseUpdates: { email: false, sms: false, inApp: false } } });

    const res = await request(app).delete(PATH).set(headers);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ channels: DEFAULT_CHANNELS, isDefault: true });
  });

  it('needs a token', async () => {
    expect((await request(app).get(PATH)).status).toBe(401);
  });
});
