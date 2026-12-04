import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { outboxMessages, processedEvents, videos } from '../../db/schema';
import { createTestContext, createVideo, migrate } from '../../test/helpers';
import { playerUrl } from './watch.service';

const ctx = createTestContext();
const { app, db } = ctx;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

const memberHeaders = (id = randomUUID()) => ({
  id,
  headers: { Authorization: `Bearer ${ctx.tokenFor(id)}` },
});
const player = (id: string) => `https://player.vimeo.com/video/${id}?h=hash${id}`;

const event = (type: string, payload: Record<string, unknown>) => ({
  id: randomUUID(),
  type,
  source: 'commerce',
  occurredAt: new Date().toISOString(),
  payload,
});

describe('watching', () => {
  it('free videos play for anyone; progress is saved only when signed in', async () => {
    const free = await createVideo(db, {
      tier: 'free',
      providerAssetId: '111',
      providerPlaybackId: player('111'),
      durationSeconds: 300,
    });
    const anon = await request(app).post(`/v1/videos/${free.slug}/playback`);
    expect(anon.body).toMatchObject({
      videoId: free.id,
      provider: 'vimeo',
      vimeoId: '111',
      startAt: 0,
      saveProgress: false,
    });
    expect(anon.body.embedUrl).toBe(
      'https://player.vimeo.com/video/111?h=hash111&dnt=1&title=0&byline=0&portrait=0&badge=0',
    );
    const { id: userId, headers } = memberHeaders();
    expect(
      (await request(app).put(`/v1/videos/${free.id}/progress`).send({ positionSeconds: 30 }))
        .status,
    ).toBe(401);
    const saved = await request(app)
      .put(`/v1/videos/${free.id}/progress`)
      .set(headers)
      .send({ positionSeconds: 95 });
    expect(saved.body).toMatchObject({ positionSeconds: 95, percent: 32, completed: false });
    // Picks up where they stopped.
    const resume = await request(app).post(`/v1/videos/${free.id}/playback`).set(headers);
    expect(resume.body).toMatchObject({ startAt: 95, saveProgress: true });
    expect(resume.body.embedUrl).toMatch(/#t=1m35s$/);
    const row = await request(app).get('/v1/videos/continue-watching').set(headers);
    expect(row.body.videos).toEqual([
      expect.objectContaining({ id: free.id, positionSeconds: 95, percent: 32, completed: false }),
    ]);

    // 90% → completed, once.
    await request(app)
      .put(`/v1/videos/${free.id}/progress`)
      .set(headers)
      .send({ positionSeconds: 280 });
    const done = await request(app)
      .put(`/v1/videos/${free.id}/progress`)
      .set(headers)
      .send({ positionSeconds: 999 });
    expect(done.body).toMatchObject({ positionSeconds: 300, percent: 100, completed: true });
    const completed = (
      await db.select().from(outboxMessages).where(eq(outboxMessages.type, 'video.completed.v1'))
    ).filter((m) => (m.payload as { userId: string }).userId === userId);
    expect(completed).toHaveLength(1);
    expect(
      (await request(app).get('/v1/videos/continue-watching').set(headers)).body.videos,
    ).toEqual([]);
    expect(
      (await request(app).post(`/v1/videos/${free.id}/playback`).set(headers)).body.startAt,
    ).toBe(0);

    // Not published, or not uploaded yet.
    const draft = await createVideo(db, { status: 'draft' });
    expect((await request(app).post(`/v1/videos/${draft.id}/playback`)).body.code).toBe(
      'video_not_found',
    );
    const empty = await createVideo(db, { tier: 'free' });
    expect((await request(app).post(`/v1/videos/${empty.id}/playback`)).body.code).toBe(
      'video_not_ready',
    );
    expect((await request(app).post('/v1/videos/no-such-video/playback')).status).toBe(404);
  });

  it('premium: bought through commerce, refunded, granted by staff; guests get it with their account', async () => {
    const premium = await createVideo(db, {
      tier: 'premium',
      providerAssetId: '222',
      providerPlaybackId: player('222'),
      durationSeconds: 1800,
    });
    const { id: userId, headers } = memberHeaders();

    expect((await request(app).post(`/v1/videos/${premium.id}/playback`)).body.code).toBe(
      'sign_in_required',
    );
    const locked = await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers);
    expect(locked.status).toBe(403);
    expect(locked.body).toMatchObject({
      code: 'video_locked',
      purchase: { kind: 'video', refId: premium.slug },
    });
    expect(
      (
        await request(app)
          .put(`/v1/videos/${premium.id}/progress`)
          .set(headers)
          .send({ positionSeconds: 5 })
      ).body.code,
    ).toBe('video_locked');

    // Paid (refId = the slug, as commerce's products use).
    const orderId = randomUUID();
    const paid = event('commerce.order.confirmed.v1', {
      orderId,
      userId,
      lines: [
        { kind: 'video', refId: premium.slug },
        { kind: 'consultation', refId: null },
        { kind: 'video', refId: 'no-such-video' },
      ],
    });
    expect(await ctx.services.entitlements.handle(paid)).toBe('handled');
    expect(await ctx.services.entitlements.handle(paid)).toBe('duplicate');
    expect((await request(app).get(`/v1/videos/${premium.slug}`).set(headers)).body.access).toBe(
      'owned',
    );
    expect((await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers)).status).toBe(
      200,
    );
    const library = await request(app).get('/v1/videos/library').set(headers);
    expect(library.body.videos).toEqual([
      expect.objectContaining({ id: premium.id, source: 'purchase', percent: 0 }),
    ]);
    const granted = (
      await db
        .select()
        .from(outboxMessages)
        .where(eq(outboxMessages.type, 'video.access.granted.v1'))
    ).filter((m) => (m.payload as { userId: string }).userId === userId);
    expect(granted).toHaveLength(1);

    // Archived: owners keep watching.
    await db.update(videos).set({ status: 'archived' }).where(eq(videos.id, premium.id));
    expect((await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers)).status).toBe(
      200,
    );
    expect(
      (await request(app).post(`/v1/videos/${premium.id}/playback`).set(memberHeaders().headers))
        .body.code,
    ).toBe('video_locked');

    // Refunded: gone. Paid again (reinstated): back.
    expect(
      await ctx.services.entitlements.handle(
        event('commerce.order.refunded.v1', { orderId, userId }),
      ),
    ).toBe('handled');
    expect(
      (await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers)).body.code,
    ).toBe('video_locked');
    expect((await request(app).get('/v1/videos/library').set(headers)).body.videos).toEqual([]);
    await ctx.services.entitlements.handle(
      event('commerce.order.reinstated.v1', {
        orderId,
        userId,
        lines: [{ kind: 'video', refId: premium.id }],
      }),
    );
    expect((await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers)).status).toBe(
      200,
    );

    // A guest's order: access waits for the account.
    const guestOrder = randomUUID();
    await ctx.services.entitlements.handle(
      event('commerce.order.confirmed.v1', {
        orderId: guestOrder,
        userId: null,
        lines: [{ kind: 'video', refId: premium.slug }],
      }),
    );
    const guest = memberHeaders();
    expect(
      (await request(app).post(`/v1/videos/${premium.id}/playback`).set(guest.headers)).body.code,
    ).toBe('video_locked');
    expect(
      await ctx.services.entitlements.handle(
        event('identity.guest.provisioned.v1', { userId: guest.id, orderId: guestOrder }),
      ),
    ).toBe('handled');
    expect(
      (await request(app).post(`/v1/videos/${premium.id}/playback`).set(guest.headers)).status,
    ).toBe(200);
    // Nothing to do for orders without videos; unknown events ignored.
    expect(
      await ctx.services.entitlements.handle(
        event('identity.guest.provisioned.v1', { userId: guest.id, orderId: randomUUID() }),
      ),
    ).toBe('ignored');
    expect(
      await ctx.services.entitlements.handle(
        event('commerce.order.confirmed.v1', { orderId: randomUUID(), userId, lines: [] }),
      ),
    ).toBe('ignored');
    expect(await ctx.services.entitlements.handle(event('something.else.v1', {}))).toBe('ignored');
    expect(
      await db.select().from(processedEvents).where(eq(processedEvents.eventId, paid.id)),
    ).toHaveLength(1);
  });

  it('staff grants and takes back access', async () => {
    const premium = await createVideo(db, {
      tier: 'premium',
      providerAssetId: '333',
      providerPlaybackId: player('333'),
    });
    const { id: userId, headers } = memberHeaders();
    const staff = { Authorization: `Bearer ${ctx.staffToken(['video_access:manage'])}` };
    const grants = `/v1/admin/videos/${premium.id}/grants`;
    expect(
      (
        await request(app)
          .post(grants)
          .set({ Authorization: `Bearer ${ctx.staffToken(['videos:manage'])}` })
          .send({ userId })
      ).status,
    ).toBe(403);
    const given = await request(app).post(grants).set(staff).send({ userId });
    expect(given.body).toMatchObject({ userId, source: 'grant', active: true });
    expect((await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers)).status).toBe(
      200,
    );
    expect((await request(app).get(grants).set(staff)).body.grants).toEqual([
      expect.objectContaining({ userId, source: 'grant', active: true }),
    ]);
    expect((await request(app).delete(`${grants}/${userId}`).set(staff)).status).toBe(204);
    expect((await request(app).delete(`${grants}/${userId}`).set(staff)).body.code).toBe(
      'grant_not_found',
    );
    expect(
      (await request(app).post(`/v1/videos/${premium.id}/playback`).set(headers)).body.code,
    ).toBe('video_locked');
    expect(
      (await request(app).get(`/v1/admin/videos/${randomUUID()}/grants`).set(staff)).status,
    ).toBe(404);
  });

  it('the local test player', async () => {
    expect((await request(app).get('/v1/videos/dev-player/1000001')).text).toContain('Test player');
    expect((await request(app).patch('/v1/videos/dev-upload/1000001')).status).toBe(204);
    expect(playerUrl('https://player.vimeo.com/video/9', 3725)).toBe(
      'https://player.vimeo.com/video/9?dnt=1&title=0&byline=0&portrait=0&badge=0#t=62m5s',
    );
  });
});
