import { baseEnvSchema, loadConfig, z } from './index';

describe('loadConfig', () => {
  it('applies defaults and coerces numbers', () => {
    const config = loadConfig(baseEnvSchema, { PORT: '3001' });
    expect(config).toEqual({ NODE_ENV: 'development', LOG_LEVEL: 'info', PORT: 3001 });
  });

  it('returns a frozen object', () => {
    const config = loadConfig(baseEnvSchema, { PORT: '3001' });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('lists every invalid variable by name without printing values', () => {
    const schema = baseEnvSchema.extend({ JWT_SECRET: z.string().min(32) });
    const run = () => loadConfig(schema, { PORT: 'abc', JWT_SECRET: 'short-secret-value' });
    expect(run).toThrow(/PORT/);
    expect(run).toThrow(/JWT_SECRET/);
    expect(run).not.toThrow(/short-secret-value/);
  });

  it('reads process.env when no env object is passed', () => {
    process.env.PORT = '3005';
    expect(loadConfig(baseEnvSchema).PORT).toBe(3005);
    delete process.env.PORT;
  });

  it('labels problems with the whole object as (root)', () => {
    expect(() => loadConfig(z.string(), {})).toThrow(/\(root\)/);
  });
});
