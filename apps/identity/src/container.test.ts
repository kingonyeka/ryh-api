import { generateSigningKey } from '@ryh/auth';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';

describe('createContainer', () => {
  it('wires the logger, database and token signer from config', async () => {
    const config = loadIdentityConfig({
      IDENTITY_DATABASE_URL: 'postgres://u:p@localhost:5432/identity',
      JWT_ISSUER: 'http://localhost:3001',
      JWT_AUDIENCE: 'ryh-api',
      JWT_SIGNING_KEY_ID: 'k1',
      JWT_SIGNING_KEY_BASE64: Buffer.from(generateSigningKey().privateKeyPem).toString('base64'),
      APP_URL: 'http://localhost:3000',
      ADMIN_APP_URL: 'http://localhost:3100',
      TOKEN_HASH_SECRET: 'a-very-long-secret-used-only-in-tests-1234',
      CORS_ORIGINS: 'http://localhost:3000',
      LOG_LEVEL: 'silent',
      STORAGE_DRIVER: 'memory',
    });
    const container = createContainer(config);

    expect(container.logger.level).toBe('silent');
    expect(container.signer.jwks().keys[0]?.kid).toBe('k1');
    expect(container.database.pool.options.application_name).toBe('identity');
    expect(container.settings.corsOrigins).toEqual(['http://localhost:3000']);
    expect(container.settings.cookies).toEqual({ secure: true, sameSite: 'lax' });
    expect(container.storage.driver).toBe('memory');

    const { token } = container.signer.sign({ id: 'u1', type: 'client', permissions: [] });
    await expect(container.verifier.verify(token)).resolves.toMatchObject({ id: 'u1' });
    await container.database.close();
  });
});
