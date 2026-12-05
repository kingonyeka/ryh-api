import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { outboxMessages, videos } from '../../db/schema';
import { createTestContext, migrate } from '../../test/helpers';

const ctx = createTestContext();
const { services, provider, db } = ctx;
const manager = { Authorization: `Bearer ${ctx.staffToken(['videos:manage'])}` };

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());
afterEach(() => {
  provider.autoFinish = true;
});

const recorded = (sessionId: string) => ({
  id: randomUUID(),
  type: 'coaching.replay.recorded.v1',
  source: 'coaching',
  occurredAt: new Date().toISOString(),
  payload: {
    sessionId,
    cohortId: randomUUID(),
    week: 1,
    title: 'January cohort · Week 1 · Why weight settles in the middle',
    downloadUrl: 'https://daily.example/rec.mp4',
    durationSeconds: 3600,
  },
});

const eventsFor = async (type: string, sessionId: string) =>
  (await db.select().from(outboxMessages).where(eq(outboxMessages.type, type))).filter(
    (m) => (m.payload as { sessionId?: string }).sessionId === sessionId,
  );

describe('class replays from coaching', () => {
  it('imports the recording into Vimeo, then tells coaching the player URL', async () => {
    const sessionId = randomUUID();
    const event = recorded(sessionId);
    expect(await services.replays.handle(event)).toBe('handled');
    expect(await services.replays.handle(event)).toBe('duplicate');
    expect(await services.replays.handle({ ...event, id: randomUUID() })).toBe('duplicate');

    const video = await db.query.videos.findFirst({ where: eq(videos.originRef, sessionId) });
    expect(video).toMatchObject({
      origin: 'coaching_replay',
      status: 'processing',
      tier: 'premium',
    });

    await services.admin.syncProcessing();
    const [ready] = await eventsFor('video.replay.ready.v1', sessionId);
    expect(ready!.payload).toMatchObject({ sessionId, videoId: video!.id, durationSeconds: 600 });
    expect(String((ready!.payload as { playerUrl: string }).playerUrl)).toContain('/dev-player/');

    // Never in the admin list or the catalog, and not editable here.
    const list = await request(ctx.app).get('/v1/admin/videos').set(manager).expect(200);
    expect(list.body.videos.some((v: { id: string }) => v.id === video!.id)).toBe(false);
    await request(ctx.app).get(`/v1/admin/videos/${video!.id}`).set(manager).expect(404);
    await request(ctx.app).get(`/v1/videos/${video!.slug}`).expect(404);
  });

  it('says when Vimeo fails, and tries again when coaching re-sends', async () => {
    provider.autoFinish = false;
    const sessionId = randomUUID();
    await services.replays.handle(recorded(sessionId));
    const video = (await db.query.videos.findFirst({ where: eq(videos.originRef, sessionId) }))!;
    provider.set(video.providerAssetId!, { state: 'failed', error: 'invalid file' });
    await services.admin.syncProcessing();
    const [failed] = await eventsFor('video.replay.failed.v1', sessionId);
    expect(failed!.payload).toMatchObject({ sessionId, reason: 'invalid file' });

    expect(await services.replays.handle(recorded(sessionId))).toBe('handled');
    const again = (await db.query.videos.findFirst({ where: eq(videos.originRef, sessionId) }))!;
    expect(again.status).toBe('processing');
    expect(again.providerAssetId).not.toBe(video.providerAssetId);
  });

  it('ignores other events, and purchases ignore replays', async () => {
    const other = { ...recorded(randomUUID()), type: 'commerce.order.confirmed.v1' };
    expect(await services.replays.handle(other)).toBe('ignored');
    expect(await services.entitlements.handle(recorded(randomUUID()))).toBe('ignored');
  });
});
