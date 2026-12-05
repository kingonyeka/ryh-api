import { loadCoachingConfig } from './config';
import { coachingDatabaseUrl, createContainer, createFiles } from './container';

const validEnv = {
  NODE_ENV: 'test',
  COACHING_DATABASE_URL: 'postgres://coaching_svc:coaching_dev@localhost:5432/coaching',
  JWT_ISSUER: 'http://localhost:3001',
  JWT_AUDIENCE: 'ryh-api',
  IDENTITY_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  CORS_ORIGINS: 'http://localhost:3000, https://ryh-client.onrender.com',
  APP_URL: 'http://localhost:3000',
  LOG_LEVEL: 'silent',
};

describe('coaching config', () => {
  it('loads valid settings with defaults', () => {
    const config = loadCoachingConfig(validEnv);
    expect(config).toMatchObject({
      PORT: 3004,
      CLASSES_PROVIDER: 'fake',
      STORAGE_DRIVER: 'memory',
      CLASS_JOIN_MINUTES_BEFORE: 10,
      CLASS_MAX_PARTICIPANTS: 25,
      JOBS_INTERVAL_MS: 60_000,
    });
    expect(config.CORS_ORIGINS).toHaveLength(2);
    expect(config.GATEWAY_SECRET).toBeUndefined();
  });

  it('names missing or invalid settings', () => {
    expect(() => loadCoachingConfig({ NODE_ENV: 'test' })).toThrow(/COACHING_DATABASE_URL/);
    expect(() => loadCoachingConfig({ ...validEnv, GATEWAY_SECRET: 'short' })).toThrow(
      /GATEWAY_SECRET/,
    );
    expect(() => loadCoachingConfig({ ...validEnv, CLASSES_PROVIDER: 'daily' })).toThrow(
      /DAILY_API_KEY/,
    );
    expect(() => loadCoachingConfig({ ...validEnv, STORAGE_DRIVER: 'cloudinary' })).toThrow(
      /CLOUDINARY_URL/,
    );
    expect(() => loadCoachingConfig({ ...validEnv, STORAGE_DRIVER: 's3' })).toThrow(/S3_BUCKET/);
  });

  it('refuses the fake classes and memory files in production', () => {
    const prod = { ...validEnv, NODE_ENV: 'production' };
    expect(() => loadCoachingConfig(prod)).toThrow(/CLASSES_PROVIDER[\s\S]*STORAGE_DRIVER/);
    expect(() =>
      loadCoachingConfig({
        ...prod,
        ALLOW_FAKE_CLASSES: 'true',
        STORAGE_DRIVER: 'cloudinary',
        CLOUDINARY_URL: 'cloudinary://key:secret@demo',
      }),
    ).not.toThrow();
  });
});

describe('container', () => {
  it('wires fake classes and memory files by default', async () => {
    const container = createContainer(
      loadCoachingConfig({ ...validEnv, CORS_VIA_GATEWAY: 'true' }),
    );
    expect(container.settings.corsViaGateway).toBe(true);
    expect(container.rooms.name).toBe('fake');
    expect(container.files.driver).toBe('memory');
    await container.database.close();
  });

  it('wires Daily, S3 and Cloudinary', async () => {
    const container = createContainer(
      loadCoachingConfig({ ...validEnv, CLASSES_PROVIDER: 'daily', DAILY_API_KEY: 'k' }),
    );
    expect(container.rooms.name).toBe('daily');
    await container.database.close();
    const s3 = createFiles(
      loadCoachingConfig({
        ...validEnv,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'b',
        S3_REGION: 'us-east-1',
        S3_ENDPOINT: 'http://localhost:9000',
        S3_ACCESS_KEY_ID: 'a',
        S3_SECRET_ACCESS_KEY: 'b',
      }),
    );
    expect(s3.driver).toBe('s3');
    expect(
      createFiles(
        loadCoachingConfig({
          ...validEnv,
          STORAGE_DRIVER: 's3',
          S3_BUCKET: 'b',
          S3_REGION: 'us-east-1',
        }),
      ).driver,
    ).toBe('s3');
    const cloud = createFiles(
      loadCoachingConfig({
        ...validEnv,
        STORAGE_DRIVER: 'cloudinary',
        CLOUDINARY_URL: 'cloudinary://key:secret@demo',
      }),
    );
    expect(cloud.driver).toBe('cloudinary');
  });

  it('points at COACHING_DATABASE_NAME inside a shared Postgres', () => {
    const config = loadCoachingConfig({
      ...validEnv,
      COACHING_DATABASE_URL: 'postgres://u:p@db.render.com:5432/ryh',
      COACHING_DATABASE_NAME: 'coaching',
    });
    expect(coachingDatabaseUrl(config)).toBe('postgres://u:p@db.render.com:5432/coaching');
    expect(coachingDatabaseUrl(loadCoachingConfig(validEnv))).toBe(validEnv.COACHING_DATABASE_URL);
  });
});
