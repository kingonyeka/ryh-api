import { loadCommsConfig } from './config';
import { commsDatabaseUrl, createContainer } from './container';

const validEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  COMMS_DATABASE_URL: 'postgres://comms_svc:comms_dev@localhost:5432/comms',
  RABBITMQ_URL: 'amqp://ryh:ryh_dev@localhost:5672',
  JWT_ISSUER: 'http://localhost:3001',
  JWT_AUDIENCE: 'ryh-api',
  IDENTITY_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  APP_URL: 'http://localhost:3000',
  EMAIL_DRIVER: 'smtp',
  SMTP_URL: 'smtp://localhost:1025',
  EMAIL_FROM: 'Reclaim Your Health <hello@reclaimyourhealth.test>',
  SMS_DRIVER: 'log',
};

describe('comms config', () => {
  it('loads local settings with defaults', () => {
    const config = loadCommsConfig(validEnv);
    expect(config).toMatchObject({ PORT: 3005, DISPATCH_INTERVAL_MS: 1000 });
    expect(config.SENDGRID_API_KEY).toBeUndefined();
  });

  it('requires each provider’s settings', () => {
    expect(() => loadCommsConfig({ ...validEnv, SMTP_URL: '' })).toThrow(/SMTP_URL/);
    expect(() => loadCommsConfig({ ...validEnv, EMAIL_DRIVER: 'resend' })).toThrow(
      /RESEND_API_KEY/,
    );
    expect(() => loadCommsConfig({ ...validEnv, EMAIL_DRIVER: 'sendgrid' })).toThrow(
      /SENDGRID_API_KEY/,
    );
    expect(() => loadCommsConfig({ ...validEnv, SMS_DRIVER: 'twilio' })).toThrow(
      /TWILIO_ACCOUNT_SID[\s\S]*TWILIO_AUTH_TOKEN[\s\S]*TWILIO_FROM/,
    );
    expect(() => loadCommsConfig({ ...validEnv, RABBITMQ_URL: 'http://x' })).toThrow(
      /RABBITMQ_URL/,
    );
  });

  it('can point at another database on the same server', () => {
    const config = loadCommsConfig({
      ...validEnv,
      COMMS_DATABASE_URL: 'postgres://u:p@db.internal:5432/identity',
      COMMS_DATABASE_NAME: 'comms',
      CREATE_DATABASE_IF_MISSING: 'true',
    });
    expect(commsDatabaseUrl(config)).toBe('postgres://u:p@db.internal:5432/comms');
    expect(commsDatabaseUrl(loadCommsConfig(validEnv))).toBe(validEnv.COMMS_DATABASE_URL);
  });

  it('wires the container', async () => {
    const container = createContainer(loadCommsConfig({ ...validEnv, CORS_VIA_GATEWAY: 'true' }));
    expect(container.settings.corsViaGateway).toBe(true);
    expect(container.channels.email.driver).toBe('smtp');
    await container.database.close();
  });
});
