import { z } from 'zod';

import { baseConfigSchema } from './base.schema';
import { ConfigValidationError, loadConfig } from './load-config';

const validEnv = {
  SERVICE_NAME: 'identity-service',
  DATABASE_URL: 'postgres://ryh:ryh@localhost:5432/identity',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  AUTH_ISSUER: 'https://auth.reclaimyourhealth.local',
};

describe('loadConfig', () => {
  it('returns typed config with defaults applied', () => {
    const config = loadConfig(baseConfigSchema, validEnv);

    expect(config.PORT).toBe(3000);
    expect(config.NODE_ENV).toBe('development');
    expect(config.AUTH_AUDIENCE).toBe('ryh-api');
  });

  it('coerces numeric values from strings', () => {
    const config = loadConfig(baseConfigSchema, { ...validEnv, PORT: '4100' });
    expect(config.PORT).toBe(4100);
  });

  it('returns a frozen object so config cannot be mutated at runtime', () => {
    const config = loadConfig(baseConfigSchema, validEnv);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('reports every invalid key at once', () => {
    const run = () => loadConfig(baseConfigSchema, { SERVICE_NAME: 'x', PORT: '99999' });

    expect(run).toThrow(ConfigValidationError);
    try {
      run();
    } catch (error) {
      const issues = (error as ConfigValidationError).issues.join('\n');
      expect(issues).toContain('PORT');
      expect(issues).toContain('DATABASE_URL');
      expect(issues).toContain('REDIS_URL');
    }
  });

  it('never echoes secret values in error messages', () => {
    expect.assertions(3);
    const schema = baseConfigSchema.extend({ RESEND_API_KEY: z.string().min(10) });
    try {
      loadConfig(schema, { ...validEnv, RESEND_API_KEY: 'short' });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('RESEND_API_KEY');
      expect(message).toContain('(value hidden)');
      expect(message).not.toContain('short');
    }
  });

  it('reads process.env when no env is passed', () => {
    const saved = { ...process.env };
    Object.assign(process.env, validEnv);
    try {
      expect(loadConfig(baseConfigSchema).SERVICE_NAME).toBe('identity-service');
    } finally {
      process.env = saved;
    }
  });

  it('treats empty values as unset, so blank optional keys in .env are accepted', () => {
    const schema = baseConfigSchema.extend({ TWILIO_VERIFY_SERVICE_SID: z.string().min(1).optional() });
    const config = loadConfig(schema, { ...validEnv, TWILIO_VERIFY_SERVICE_SID: '', PORT: '' });
    expect(config.TWILIO_VERIFY_SERVICE_SID).toBeUndefined();
    expect(config.PORT).toBe(3000);
  });

  it('lets services extend the base schema', () => {
    const schema = baseConfigSchema.extend({ FEATURE_FLAG: z.coerce.boolean().default(false) });
    const config = loadConfig(schema, { ...validEnv, FEATURE_FLAG: 'true' });
    expect(config.FEATURE_FLAG).toBe(true);
  });
});