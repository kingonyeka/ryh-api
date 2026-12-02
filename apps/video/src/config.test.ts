import { createContainer } from './container';
import { loadVideoConfig } from './config';

const validEnv = {
  NODE_ENV: 'test',
  VIDEO_DATABASE_URL: 'postgres://video_svc:video_dev@localhost:5432/video',
  JWT_ISSUER: 'http://localhost:3001',
  JWT_AUDIENCE: 'ryh-api',
  IDENTITY_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  CORS_ORIGINS: 'http://localhost:3000, https://ryh-client.onrender.com',
};

describe('video config', () => {
  it('loads valid settings with defaults', () => {
    const config = loadVideoConfig(validEnv);
    expect(config.PORT).toBe(3007);
    expect(config.CORS_ORIGINS).toEqual([
      'http://localhost:3000',
      'https://ryh-client.onrender.com',
    ]);
    expect(config.MIGRATE_ON_START).toBe(false);
    expect(config.GATEWAY_SECRET).toBeUndefined();
  });

  it('names missing or invalid settings', () => {
    expect(() => loadVideoConfig({ NODE_ENV: 'test' })).toThrow(
      /VIDEO_DATABASE_URL[\s\S]*IDENTITY_JWKS_URL/,
    );
    expect(() => loadVideoConfig({ ...validEnv, GATEWAY_SECRET: 'short' })).toThrow(
      /GATEWAY_SECRET/,
    );
  });

  it('wires the container', async () => {
    const container = createContainer(
      loadVideoConfig({ ...validEnv, LOG_LEVEL: 'silent', CORS_VIA_GATEWAY: 'true' }),
    );
    expect(container.settings.corsViaGateway).toBe(true);
    await container.database.close();
  });
});
