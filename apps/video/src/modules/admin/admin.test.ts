import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestContext, migrate } from '../../test/helpers';
import { slugify } from './admin.service';

const ctx = createTestContext();
const { app, provider } = ctx;
const manager = { Authorization: `Bearer ${ctx.staffToken(['videos:manage'])}` };

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());
afterEach(() => {
  provider.autoFinish = true;
});

const unique = () => randomUUID().slice(0, 8);

describe('staff: adding videos', () => {
  it('upload from the admin app: draft → tus upload → processing → ready → published', async () => {
    const title = `Why weight settles around the middle ${unique()}`;
    const created = await request(app)
      .post('/v1/admin/videos')
      .set(manager)
      .send({ title, tier: 'free', description: 'Ten minutes.' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: 'draft',
      tier: 'free',
      slug: slugify(title),
      owners: 0,
    });
    const id = created.body.id as string;
    expect(
      (await request(app).post('/v1/admin/videos').set(manager).send({ title, tier: 'free' })).body
        .code,
    ).toBe('slug_taken');
    expect((await request(app).post(`/v1/admin/videos/${id}/publish`).set(manager)).body.code).toBe(
      'video_not_ready',
    );
    expect((await request(app).post(`/v1/admin/videos/${id}/sync`).set(manager)).body.code).toBe(
      'no_video_file',
    );

    provider.autoFinish = false;
    const upload = await request(app)
      .post(`/v1/admin/videos/${id}/upload`)
      .set(manager)
      .send({ size: 734_003_200 });
    expect(upload.body).toMatchObject({
      video: { status: 'processing', vimeoId: expect.stringMatching(/^\d+$/) },
      upload: {
        approach: 'tus',
        uploadUrl: expect.stringContaining('/dev-upload/'),
        size: 734_003_200,
      },
    });
    const vimeoId = upload.body.video.vimeoId as string;
    // Still encoding.
    expect((await request(app).post(`/v1/admin/videos/${id}/sync`).set(manager)).body.status).toBe(
      'processing',
    );
    // Vimeo finished: the job picks it up.
    provider.set(vimeoId, {
      state: 'available',
      durationSeconds: 612,
      thumbnailUrl: 'https://i.vimeocdn.com/video/1_1280x720',
      playerUrl: `https://player.vimeo.com/video/${vimeoId}?h=abc123`,
    });
    expect(await ctx.services.jobs.runOnce()).toEqual({ processed: expect.any(Number) });
    const ready = await request(app).get(`/v1/admin/videos/${id}`).set(manager);
    expect(ready.body).toMatchObject({
      status: 'ready',
      durationSeconds: 612,
      thumbnailUrl: 'https://i.vimeocdn.com/video/1_1280x720',
      playerUrl: `https://player.vimeo.com/video/${vimeoId}?h=abc123`,
    });
    // Not in the catalog until published.
    expect((await request(app).get(`/v1/videos/${created.body.slug}`)).status).toBe(404);
    const published = await request(app).post(`/v1/admin/videos/${id}/publish`).set(manager);
    expect(published.body).toMatchObject({ status: 'published', publishedAt: expect.any(String) });
    expect((await request(app).get(`/v1/videos/${created.body.slug}`)).body.access).toBe('free');
    expect(
      (await request(app).post(`/v1/admin/videos/${id}/upload`).set(manager).send({ size: 10 }))
        .body.code,
    ).toBe('video_published');

    // Archive and back.
    expect(
      (await request(app).post(`/v1/admin/videos/${id}/archive`).set(manager)).body.status,
    ).toBe('archived');
    expect((await request(app).post(`/v1/admin/videos/${id}/archive`).set(manager)).body.code).toBe(
      'video_not_published',
    );
    expect((await request(app).get(`/v1/videos/${created.body.slug}`)).status).toBe(404);
    expect(
      (await request(app).post(`/v1/admin/videos/${id}/publish`).set(manager)).body.status,
    ).toBe('published');
  });

  it('link a video already on Vimeo; failures are shown', async () => {
    const created = await request(app)
      .post('/v1/admin/videos')
      .set(manager)
      .send({ title: `Masterclass ${unique()}`, tier: 'premium', slug: `masterclass-${unique()}` });
    const id = created.body.id as string;
    const bad = await request(app)
      .post(`/v1/admin/videos/${id}/link`)
      .set(manager)
      .send({ vimeo: 'youtube.com/x' });
    expect(bad.body.code).toBe('invalid_vimeo_link');
    const missing = await request(app)
      .post(`/v1/admin/videos/${id}/link`)
      .set(manager)
      .send({ vimeo: '404404' });
    expect(missing.body.code).toBe('provider_video_not_found');
    const vimeoId = String(Date.now()).slice(-9);
    const linked = await request(app)
      .post(`/v1/admin/videos/${id}/link`)
      .set(manager)
      .send({ vimeo: `https://vimeo.com/${vimeoId}/0a1b2c3d4e` });
    expect(linked.body).toMatchObject({ status: 'ready', vimeoId, durationSeconds: 600 });
    // The same Vimeo video can't be linked twice.
    const other = await request(app)
      .post('/v1/admin/videos')
      .set(manager)
      .send({ title: `Other ${unique()}`, tier: 'free' });
    expect(
      (
        await request(app)
          .post(`/v1/admin/videos/${other.body.id}/link`)
          .set(manager)
          .send({ vimeo: vimeoId })
      ).body.code,
    ).toBe('vimeo_video_taken');

    // Vimeo couldn't process a file.
    provider.autoFinish = false;
    const upload = await request(app)
      .post(`/v1/admin/videos/${other.body.id}/upload`)
      .set(manager)
      .send({ size: 5 });
    provider.set(upload.body.video.vimeoId, { state: 'failed', error: 'transcoding_error' });
    const failed = await request(app).post(`/v1/admin/videos/${other.body.id}/sync`).set(manager);
    expect(failed.body).toMatchObject({ status: 'failed', processingError: 'transcoding_error' });
  });

  it('edits, lists, reorders; permissions', async () => {
    const a = await request(app)
      .post('/v1/admin/videos')
      .set(manager)
      .send({ title: `A ${unique()}`, tier: 'free' });
    const b = await request(app)
      .post('/v1/admin/videos')
      .set(manager)
      .send({ title: `B ${unique()}`, tier: 'free' });
    const edited = await request(app)
      .patch(`/v1/admin/videos/${a.body.id}`)
      .set(manager)
      .send({ description: 'New words', thumbnailUrl: 'https://cdn.example.com/a.jpg' });
    expect(edited.body).toMatchObject({
      description: 'New words',
      thumbnailUrl: 'https://cdn.example.com/a.jpg',
    });
    expect(
      (await request(app).patch(`/v1/admin/videos/${a.body.id}`).set(manager).send({})).status,
    ).toBe(400);
    const order = await request(app)
      .put('/v1/admin/videos/order')
      .set(manager)
      .send({ ids: [b.body.id, a.body.id] });
    const ids = (order.body.videos as { id: string }[]).map((v) => v.id);
    expect(ids.indexOf(b.body.id)).toBeLessThan(ids.indexOf(a.body.id));
    expect(
      (
        await request(app)
          .put('/v1/admin/videos/order')
          .set(manager)
          .send({ ids: [randomUUID()] })
      ).body.code,
    ).toBe('video_not_found');
    const drafts = await request(app)
      .get('/v1/admin/videos')
      .set(manager)
      .query({ status: 'draft' });
    expect((drafts.body.videos as { status: string }[]).every((v) => v.status === 'draft')).toBe(
      true,
    );
    expect((await request(app).get(`/v1/admin/videos/${randomUUID()}`).set(manager)).status).toBe(
      404,
    );

    const reader = { Authorization: `Bearer ${ctx.staffToken(['video_access:manage'])}` };
    expect((await request(app).get('/v1/admin/videos').set(reader)).status).toBe(403);
    expect((await request(app).get('/v1/admin/videos')).status).toBe(401);
    const member = { Authorization: `Bearer ${ctx.tokenFor(randomUUID())}` };
    expect((await request(app).get('/v1/admin/videos').set(member)).status).toBe(403);
  });
});
