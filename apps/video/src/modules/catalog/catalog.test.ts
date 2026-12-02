import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { videoEntitlements } from '../../db/schema';
import { createTestContext, createVideo, migrate } from '../../test/helpers';

const { app, database, db, tokenFor } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

const bearer = (userId: string) => ({ Authorization: `Bearer ${tokenFor(userId)}` });

describe('GET /v1/videos', () => {
  it('lists published videos only, locking premium ones for visitors', async () => {
    const free = await createVideo(db, { tier: 'free', sortOrder: -100 });
    const premium = await createVideo(db, { tier: 'premium', sortOrder: -99 });
    const draft = await createVideo(db, { status: 'draft' });

    const res = await request(app).get('/v1/videos');
    expect(res.status).toBe(200);
    const byId = new Map(res.body.videos.map((v: { id: string }) => [v.id, v]));
    expect(byId.get(free.id)).toMatchObject({ access: 'free', tier: 'free' });
    expect(byId.get(premium.id)).toMatchObject({ access: 'locked', tier: 'premium' });
    expect(byId.has(draft.id)).toBe(false);
  });

  it('shows premium videos a member bought as owned (until refunded)', async () => {
    const userId = randomUUID();
    const bought = await createVideo(db, { tier: 'premium' });
    const refunded = await createVideo(db, { tier: 'premium' });
    await db.insert(videoEntitlements).values([
      { userId, videoId: bought.id, source: 'purchase', orderId: 'ORD-1' },
      { userId, videoId: refunded.id, source: 'purchase', orderId: 'ORD-2', revokedAt: new Date() },
    ]);

    const res = await request(app).get('/v1/videos').set(bearer(userId));
    const access = Object.fromEntries(
      res.body.videos.map((v: { id: string; access: string }) => [v.id, v.access]),
    );
    expect(access[bought.id]).toBe('owned');
    expect(access[refunded.id]).toBe('locked');
  });

  it('refuses a bad token', async () => {
    const res = await request(app).get('/v1/videos').set('Authorization', 'Bearer nope');
    expect(res.status).toBe(401);
  });
});

describe('GET /v1/videos/:slug', () => {
  it('returns one published video', async () => {
    const userId = randomUUID();
    const video = await createVideo(db, { tier: 'premium' });
    await db.insert(videoEntitlements).values({ userId, videoId: video.id, source: 'grant' });

    const res = await request(app).get(`/v1/videos/${video.slug}`).set(bearer(userId));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: video.id,
      title: 'Metabolic Masterclass',
      access: 'owned',
    });

    const free = await createVideo(db);
    expect((await request(app).get(`/v1/videos/${free.slug}`)).body.access).toBe('free');
  });

  it('answers 404 for drafts and unknown slugs, 400 for bad slugs', async () => {
    const draft = await createVideo(db, { status: 'draft' });
    expect((await request(app).get(`/v1/videos/${draft.slug}`)).body.code).toBe('video_not_found');
    expect((await request(app).get('/v1/videos/no-such-video')).status).toBe(404);
    expect((await request(app).get('/v1/videos/Bad_Slug!')).status).toBe(400);
  });
});
