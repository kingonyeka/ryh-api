import request from 'supertest';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { sessions, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import {
  createMember,
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
} from '../../test/helpers';
import { processPhoto } from './photo.service';

const { app, auth, database, db, storage } = createTestContext();

/** A token from this app's signer, for members without a password (Google/Apple sign-ups). */
const tokenFor = (userId: string) =>
  auth.signer.sign({ id: userId, type: 'client', permissions: [] }).token;

beforeAll(() => migrate(database));
afterAll(() => database.close());

async function signIn(email: string, password = 'Reclaim2026') {
  const res = await request(app).post('/v1/auth/login').send({ email, password });
  return {
    token: res.body.accessToken as string,
    cookie: parseSetCookie(res.headers['set-cookie'])!.cookie,
  };
}

async function member(options: Parameters<typeof createMember>[1] = {}) {
  const created = await createMember(db, options);
  const { token, cookie } =
    created.password === null
      ? { token: '', cookie: '' }
      : await signIn(created.user.email, created.password);
  return { ...created, token, cookie, auth: { Authorization: `Bearer ${token}` } };
}

const image = (format: 'png' | 'jpeg', width = 800, height = 600) =>
  sharp({ create: { width, height, channels: 3, background: '#e85d2a' } })
    [format]()
    .toBuffer();

describe('GET /v1/account/me', () => {
  it('needs a token', async () => {
    expect((await request(app).get('/v1/account/me')).status).toBe(401);
  });

  it('returns the profile with first and last name derived from the full name', async () => {
    const { user, auth } = await member();
    const res = await request(app).get('/v1/account/me').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: user.id,
      firstName: 'Tolu',
      lastName: 'Adebayo',
      avatarUrl: null,
      timeZone: 'America/New_York',
      hasPassword: true,
      address: null,
      emergencyContact: null,
    });
    expect(res.body.passwordChangedAt).toEqual(expect.any(String));
  });

  it('refuses a disabled account', async () => {
    const { user, auth } = await member();
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    expect((await request(app).get('/v1/account/me').set(auth)).status).toBe(401);
  });
});

describe('PATCH /v1/account/profile', () => {
  it('saves name, time zone, address and emergency contact, and tells other services', async () => {
    const { user, auth } = await member();
    const res = await request(app)
      .patch('/v1/account/profile')
      .set(auth)
      .send({
        firstName: ' Tolulope ',
        lastName: 'Adebayo-King',
        timeZone: 'Africa/Lagos',
        address: {
          line1: '12 Main St',
          city: 'New York',
          region: 'NY',
          postalCode: '10001',
          country: 'us',
        },
        emergencyContact: {
          name: 'Ade Adebayo',
          relationship: 'Brother',
          phone: '+1 (555) 010-2000',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      firstName: 'Tolulope',
      lastName: 'Adebayo-King',
      fullName: 'Tolulope Adebayo-King',
      timeZone: 'Africa/Lagos',
      address: { line1: '12 Main St', line2: null, city: 'New York', country: 'US' },
      emergencyContact: { name: 'Ade Adebayo', relationship: 'Brother', phone: '+15550102000' },
    });

    const event = await latestEvent(db, IdentityEvents.userUpdated, { userId: user.id });
    expect(event).toMatchObject({ fullName: 'Tolulope Adebayo-King', timeZone: 'Africa/Lagos' });
  });

  it('changes one name only, and clears address and contact with null', async () => {
    const { auth } = await member();
    await request(app)
      .patch('/v1/account/profile')
      .set(auth)
      .send({
        address: { city: 'Austin' },
        emergencyContact: { name: 'Bo Li', relationship: 'Friend', phone: '+15550102001' },
      });

    const res = await request(app)
      .patch('/v1/account/profile')
      .set(auth)
      .send({ lastName: 'Okafor', address: null, emergencyContact: null });
    expect(res.body).toMatchObject({
      fullName: 'Tolu Okafor',
      address: null,
      emergencyContact: null,
    });
  });

  it('rejects empty bodies, unknown fields and bad values', async () => {
    const { auth } = await member();
    const send = (body: object) => request(app).patch('/v1/account/profile').set(auth).send(body);

    expect((await send({})).status).toBe(400);
    expect((await send({ email: 'x@example.com' })).status).toBe(400);
    const bad = await send({
      firstName: '',
      timeZone: 'Mars/Olympus',
      address: { country: 'USA' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors.map((e: { field: string }) => e.field).sort()).toEqual([
      'address.country',
      'firstName',
      'timeZone',
    ]);
  });
});

describe('profile photo', () => {
  it('stores a resized, cleaned WebP and returns its URL (also on sign-in)', async () => {
    const { user, auth } = await member();
    const res = await request(app)
      .put('/v1/account/photo')
      .set(auth)
      .attach('photo', await image('jpeg', 1200, 900), 'me.jpg');

    expect(res.status).toBe(200);
    expect(res.body.avatarUrl).toMatch(
      new RegExp(`^http://storage\\.test/avatars/${user.id}/[\\w-]{16}\\.webp$`),
    );
    const key = res.body.avatarUrl.replace('http://storage.test/', '');
    const stored = storage.files.get(key)!;
    expect(stored.contentType).toBe('image/webp');
    expect(await sharp(stored.body).metadata()).toMatchObject({
      format: 'webp',
      width: 512,
      height: 512,
    });

    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: user.email, password: 'Reclaim2026' });
    expect(login.body.user.avatarUrl).toBe(res.body.avatarUrl);

    const event = await latestEvent(db, IdentityEvents.userUpdated, { userId: user.id });
    expect(event!.avatarUrl).toBe(res.body.avatarUrl);
  });

  it('keeps one previous photo for undo, and deletes older ones', async () => {
    const { auth } = await member();
    const upload = async () =>
      (
        await request(app)
          .put('/v1/account/photo')
          .set(auth)
          .attach('photo', await image('png'), 'p.png')
      ).body.avatarUrl as string;
    const keyOf = (url: string) => url.replace('http://storage.test/', '');

    const first = await upload();
    const second = await upload();
    const undone = await request(app).post('/v1/account/photo/undo').set(auth);
    expect(undone.body.avatarUrl).toBe(first);
    const redone = await request(app).post('/v1/account/photo/undo').set(auth);
    expect(redone.body.avatarUrl).toBe(second);

    const third = await upload();
    expect(storage.files.has(keyOf(first))).toBe(false);
    expect(storage.files.has(keyOf(second))).toBe(true);
    expect(storage.files.has(keyOf(third))).toBe(true);
  });

  it('removes the photo, and undo brings it back', async () => {
    const { auth } = await member();
    const url = (
      await request(app)
        .put('/v1/account/photo')
        .set(auth)
        .attach('photo', await image('png'), 'p.png')
    ).body.avatarUrl;

    expect((await request(app).delete('/v1/account/photo').set(auth)).body.avatarUrl).toBeNull();
    expect((await request(app).post('/v1/account/photo/undo').set(auth)).body.avatarUrl).toBe(url);
  });

  it('undo after the very first photo means no photo; with nothing at all it is an error', async () => {
    const { auth } = await member();
    expect((await request(app).post('/v1/account/photo/undo').set(auth)).body.code).toBe(
      'nothing_to_undo',
    );
    expect((await request(app).delete('/v1/account/photo').set(auth)).body.avatarUrl).toBeNull();

    await request(app)
      .put('/v1/account/photo')
      .set(auth)
      .attach('photo', await image('png'), 'p.png');
    expect((await request(app).post('/v1/account/photo/undo').set(auth)).body.avatarUrl).toBeNull();
  });

  it('refuses missing files, fake images, HEIC and files over 5 MB', async () => {
    const { auth } = await member();
    const put = () => request(app).put('/v1/account/photo').set(auth);

    expect((await put()).body.code).toBe('photo_missing');
    expect((await put().attach('other', await image('png'), 'p.png')).body.code).toBe(
      'photo_missing',
    );

    const fake = await put().attach('photo', Buffer.from('not an image'), 'evil.jpg');
    expect(fake.status).toBe(415);
    expect(fake.body.code).toBe('photo_unsupported');

    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
      .gif()
      .toBuffer();
    expect((await put().attach('photo', gif, 'a.gif')).status).toBe(415);

    const big = await put().attach('photo', Buffer.alloc(5 * 1024 * 1024 + 1), 'big.jpg');
    expect(big.status).toBe(413);
    expect(big.body.code).toBe('photo_too_large');
  });

  it('survives a clean-up failure, and stores nothing for a disabled account', async () => {
    const { user, auth } = await member();
    await request(app)
      .put('/v1/account/photo')
      .set(auth)
      .attach('photo', await image('png'), 'a.png');
    await request(app)
      .put('/v1/account/photo')
      .set(auth)
      .attach('photo', await image('png'), 'b.png');

    const realDelete = storage.delete.bind(storage);
    storage.delete = () => Promise.reject(new Error('storage down'));
    const res = await request(app)
      .put('/v1/account/photo')
      .set(auth)
      .attach('photo', await image('png'), 'c.png');
    expect(res.status).toBe(200);
    storage.delete = realDelete;

    const before = storage.files.size;
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    const refused = await request(app)
      .put('/v1/account/photo')
      .set(auth)
      .attach('photo', await image('png'), 'd.png');
    expect(refused.status).toBe(401);
    expect(storage.files.size).toBe(before);
  });

  it('processPhoto rotates by EXIF and strips metadata', async () => {
    const withExif = await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#fff' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const out = await sharp(await processPhoto(withExif)).metadata();
    expect(out.exif).toBeUndefined();
    expect(out.orientation).toBeUndefined();
  });
});

describe('POST /v1/account/password', () => {
  const change = (headers: Record<string, string>, body: object) =>
    request(app).post('/v1/account/password').set(headers).send(body);

  it('changes the password, keeps this device and signs out the others', async () => {
    const { user, auth } = await member();
    const other = await signIn(user.email);

    const res = await change(auth, {
      currentPassword: 'Reclaim2026',
      newPassword: 'Fresh2026Start',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ passwordUpdated: true, otherDevicesSignedOut: 1 });

    const refreshOther = await request(app).post('/v1/auth/refresh').set('Cookie', other.cookie);
    expect(refreshOther.status).toBe(401);
    const live = await db.query.sessions.findMany({ where: eq(sessions.userId, user.id) });
    expect(live.filter((s) => !s.revokedAt)).toHaveLength(1);

    expect((await signIn(user.email, 'Fresh2026Start')).token).toEqual(expect.any(String));
    const event = await latestEvent(db, IdentityEvents.passwordChanged, { userId: user.id });
    expect(event!.email).toBe(user.email);
  });

  it('checks the current password and the rules', async () => {
    const { user, auth } = await member();
    const codes = async (body: object) => (await change(auth, body)).body.code as string;

    expect(await codes({ newPassword: 'Fresh2026Start' })).toBe('current_password_required');
    expect(await codes({ currentPassword: 'Wrong2026', newPassword: 'Fresh2026Start' })).toBe(
      'current_password_invalid',
    );
    expect(await codes({ currentPassword: 'Reclaim2026', newPassword: 'Reclaim2026' })).toBe(
      'password_unchanged',
    );
    const local = user.email.split('@')[0]!;
    expect(await codes({ currentPassword: 'Reclaim2026', newPassword: `X1${local}` })).toBe(
      'password_contains_email',
    );
    expect(await codes({ currentPassword: 'Reclaim2026', newPassword: 'short' })).toBe(
      'validation_failed',
    );
  });

  it('lets a Google or Apple member set a first password without a current one', async () => {
    const { user } = await createMember(db, { password: null });
    const google = { Authorization: `Bearer ${tokenFor(user.id)}` };

    const res = await change(google, { newPassword: 'FirstPass2026' });
    expect(res.status).toBe(200);
    expect(res.body.otherDevicesSignedOut).toBe(0);
    expect((await request(app).get('/v1/account/me').set(google)).body.hasPassword).toBe(true);
  });
});
