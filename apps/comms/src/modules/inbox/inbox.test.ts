import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { notifications } from '../../db/schema';
import { createTestContext, migrate } from '../../test/helpers';

const { app, database, db, tokenFor } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

async function inbox(count: number) {
  const userId = randomUUID();
  for (let i = 0; i < count; i += 1) {
    await db.insert(notifications).values({
      userId,
      eventId: randomUUID(),
      notificationKey: 'test',
      category: 'reportsAndResults',
      title: `Notification ${i}`,
      body: 'Body',
      link: '/reports',
      createdAt: new Date(Date.now() - (count - i) * 1000),
    });
  }
  return { userId, auth: { Authorization: `Bearer ${tokenFor(userId)}` } };
}

describe('in-app notifications', () => {
  it('lists newest first with the unread count, in pages', async () => {
    const { auth } = await inbox(3);
    const first = await request(app).get('/v1/notifications?limit=2').set(auth);
    expect(first.status).toBe(200);
    expect(first.body.notifications.map((n: { title: string }) => n.title)).toEqual([
      'Notification 2',
      'Notification 1',
    ]);
    expect(first.body.unreadCount).toBe(3);

    const second = await request(app)
      .get(`/v1/notifications?limit=2&before=${encodeURIComponent(first.body.nextBefore)}`)
      .set(auth);
    expect(second.body.notifications.map((n: { title: string }) => n.title)).toEqual([
      'Notification 0',
    ]);
    expect(second.body.nextBefore).toBeNull();
  });

  it('marks one as read, then all', async () => {
    const { auth } = await inbox(3);
    const list = await request(app).get('/v1/notifications').set(auth);
    const id = list.body.notifications[0].id as string;

    const one = await request(app).post(`/v1/notifications/${id}/read`).set(auth);
    expect(one.body.readAt).toEqual(expect.any(String));
    expect(one.body.unreadCount).toBe(2);
    expect(
      (await request(app).post(`/v1/notifications/${id}/read`).set(auth)).body.unreadCount,
    ).toBe(2);

    const all = await request(app).post('/v1/notifications/read-all').set(auth);
    expect(all.body).toEqual({ updated: 2, unreadCount: 0 });
  });

  it("can't see or touch someone else's notifications", async () => {
    const owner = await inbox(1);
    const other = await inbox(0);
    const id = (await request(app).get('/v1/notifications').set(owner.auth)).body.notifications[0]
      .id as string;
    const res = await request(app).post(`/v1/notifications/${id}/read`).set(other.auth);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('notification_not_found');
    expect(
      (await request(app).get('/v1/notifications').set(other.auth)).body.notifications,
    ).toEqual([]);
  });

  it('validates input and needs a token', async () => {
    const { auth } = await inbox(0);
    expect((await request(app).get('/v1/notifications?limit=500').set(auth)).status).toBe(400);
    expect((await request(app).post('/v1/notifications/nope/read').set(auth)).status).toBe(400);
    expect((await request(app).get('/v1/notifications')).status).toBe(401);
  });
});
