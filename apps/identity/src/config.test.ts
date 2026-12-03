import { generateSigningKey } from '@ryh/auth';
import { loadIdentityConfig } from './config';

const validEnv = {
  IDENTITY_DATABASE_URL: 'postgres://u:p@localhost:5432/identity',
  JWT_ISSUER: 'http://localhost:3001',
  JWT_AUDIENCE: 'ryh-api',
  JWT_SIGNING_KEY_ID: 'k1',
  JWT_SIGNING_KEY_BASE64: Buffer.from(generateSigningKey().privateKeyPem).toString('base64'),
  APP_URL: 'http://localhost:3000',
  ADMIN_APP_URL: 'http://localhost:3100',
  TOKEN_HASH_SECRET: 'a-very-long-secret-used-only-in-tests-1234',
  STORAGE_DRIVER: 'memory',
};

describe('loadIdentityConfig', () => {
  it('takes the first super admin as a pair (email and name)', () => {
    expect(() =>
      loadIdentityConfig({ ...validEnv, BOOTSTRAP_ADMIN_EMAIL: 'lee@example.com' }),
    ).toThrow(/BOOTSTRAP_ADMIN_NAME/);
    expect(
      loadIdentityConfig({
        ...validEnv,
        BOOTSTRAP_ADMIN_EMAIL: 'lee@example.com',
        BOOTSTRAP_ADMIN_NAME: 'Lee Owonikoko',
      }).BOOTSTRAP_ADMIN_EMAIL,
    ).toBe('lee@example.com');
    expect(() => loadIdentityConfig({ ...validEnv, ADMIN_APP_URL: 'nope' })).toThrow(
      /ADMIN_APP_URL/,
    );
  });

  it('applies defaults and decodes the signing key', () => {
    const config = loadIdentityConfig(validEnv);
    expect(config.PORT).toBe(3001);
    expect(config.IDENTITY_DATABASE_SSL).toBe(false);
    expect(config.JWT_SIGNING_KEY_BASE64).toContain('BEGIN PRIVATE KEY');
    expect(config.CORS_ORIGINS).toEqual([]);
    expect(config.REFRESH_COOKIE_SECURE).toBe(true);
    expect(config.REFRESH_COOKIE_SAMESITE).toBe('lax');
    expect(config.DEV_LOG_AUTH_SECRETS).toBe(false);
    expect(config.CORS_VIA_GATEWAY).toBe(false);
    expect(config.MIGRATE_ON_START).toBe(false);
    expect(config.GATEWAY_SECRET).toBeUndefined();
    expect(config.GOOGLE_CLIENT_IDS).toEqual([]);
    expect(config.APPLE_CLIENT_IDS).toEqual([]);
  });

  it('splits the Google and Apple client IDs into lists', () => {
    const config = loadIdentityConfig({
      ...validEnv,
      GOOGLE_CLIENT_IDS: 'web.apps.googleusercontent.com, ios.apps.googleusercontent.com',
      APPLE_CLIENT_IDS: 'com.reclaimyourhealth.web,',
    });
    expect(config.GOOGLE_CLIENT_IDS).toEqual([
      'web.apps.googleusercontent.com',
      'ios.apps.googleusercontent.com',
    ]);
    expect(config.APPLE_CLIENT_IDS).toEqual(['com.reclaimyourhealth.web']);
  });

  it('reads GATEWAY_SECRET, treats an empty one as off and rejects a short one', () => {
    const secret = 'a-gateway-secret-of-at-least-32-characters';
    expect(loadIdentityConfig({ ...validEnv, GATEWAY_SECRET: secret }).GATEWAY_SECRET).toBe(secret);
    expect(loadIdentityConfig({ ...validEnv, GATEWAY_SECRET: '' }).GATEWAY_SECRET).toBeUndefined();
    expect(() => loadIdentityConfig({ ...validEnv, GATEWAY_SECRET: 'short' })).toThrow(
      /GATEWAY_SECRET/,
    );
  });

  it('splits CORS_ORIGINS into a list', () => {
    const config = loadIdentityConfig({
      ...validEnv,
      CORS_ORIGINS: 'http://localhost:3000, https://app.example.com',
    });
    expect(config.CORS_ORIGINS).toEqual(['http://localhost:3000', 'https://app.example.com']);
  });

  it('requires secure cookies when SameSite is none', () => {
    expect(() =>
      loadIdentityConfig({
        ...validEnv,
        REFRESH_COOKIE_SAMESITE: 'none',
        REFRESH_COOKIE_SECURE: 'false',
      }),
    ).toThrow(/REFRESH_COOKIE_SECURE/);
  });

  it('refuses to log auth secrets in production', () => {
    expect(() =>
      loadIdentityConfig({ ...validEnv, NODE_ENV: 'production', DEV_LOG_AUTH_SECRETS: 'true' }),
    ).toThrow(/DEV_LOG_AUTH_SECRETS/);
  });

  it('reads IDENTITY_DATABASE_SSL=true', () => {
    expect(
      loadIdentityConfig({ ...validEnv, IDENTITY_DATABASE_SSL: 'true' }).IDENTITY_DATABASE_SSL,
    ).toBe(true);
  });

  it('rejects a signing key that is not a base64 PEM', () => {
    expect(() =>
      loadIdentityConfig({
        ...validEnv,
        JWT_SIGNING_KEY_BASE64: Buffer.from('nope').toString('base64'),
      }),
    ).toThrow(/JWT_SIGNING_KEY_BASE64/);
  });

  it('accepts an optional RabbitMQ URL', () => {
    expect(loadIdentityConfig({ ...validEnv, RABBITMQ_URL: '' }).RABBITMQ_URL).toBeUndefined();
    expect(
      loadIdentityConfig({ ...validEnv, RABBITMQ_URL: 'amqp://ryh:ryh_dev@localhost:5672' })
        .RABBITMQ_URL,
    ).toBe('amqp://ryh:ryh_dev@localhost:5672');
    expect(() => loadIdentityConfig({ ...validEnv, RABBITMQ_URL: 'http://x' })).toThrow(
      /RABBITMQ_URL/,
    );
  });

  it('requires STORAGE_DRIVER and the settings of the chosen driver', () => {
    const { STORAGE_DRIVER: _omit, ...withoutDriver } = validEnv;
    expect(() => loadIdentityConfig(withoutDriver)).toThrow(/STORAGE_DRIVER/);

    expect(() => loadIdentityConfig({ ...validEnv, STORAGE_DRIVER: 'cloudinary' })).toThrow(
      /CLOUDINARY_URL/,
    );
    expect(() =>
      loadIdentityConfig({
        ...validEnv,
        STORAGE_DRIVER: 'cloudinary',
        CLOUDINARY_URL: 'https://wrong.example.com',
      }),
    ).toThrow(/CLOUDINARY_URL/);
    const cloudinary = loadIdentityConfig({
      ...validEnv,
      STORAGE_DRIVER: 'cloudinary',
      CLOUDINARY_URL: 'cloudinary://key:secret@demo',
      CLOUDINARY_FOLDER: 'ryh-staging',
    });
    expect(cloudinary.CLOUDINARY_FOLDER).toBe('ryh-staging');

    expect(() => loadIdentityConfig({ ...validEnv, STORAGE_DRIVER: 's3' })).toThrow(
      /S3_BUCKET[\s\S]*S3_REGION[\s\S]*S3_PUBLIC_BASE_URL/,
    );
    const s3 = {
      ...validEnv,
      STORAGE_DRIVER: 's3',
      S3_BUCKET: 'ryh-dev',
      S3_REGION: 'us-east-1',
      S3_PUBLIC_BASE_URL: 'http://localhost:9000/ryh-dev',
      S3_ENDPOINT: '',
    };
    expect(loadIdentityConfig(s3).S3_ENDPOINT).toBeUndefined();
    expect(() => loadIdentityConfig({ ...s3, S3_ACCESS_KEY_ID: 'only-one' })).toThrow(
      /S3_SECRET_ACCESS_KEY/,
    );

    expect(() => loadIdentityConfig({ ...validEnv, NODE_ENV: 'production' })).toThrow(
      /STORAGE_DRIVER/,
    );
  });

  it('names every missing variable', () => {
    expect(() => loadIdentityConfig({})).toThrow(/IDENTITY_DATABASE_URL[\s\S]*APP_URL/);
  });

  it('reads process.env by default', () => {
    const saved = { ...process.env };
    Object.assign(process.env, validEnv);
    expect(loadIdentityConfig().JWT_AUDIENCE).toBe('ryh-api');
    process.env = saved;
  });
});
