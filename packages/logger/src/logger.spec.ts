import type { IncomingMessage } from 'node:http';
import { Writable } from 'node:stream';

import { resolveCorrelationId } from './correlation';
import { createLogger } from './create-logger';
import { REDACTED } from './redaction';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      callback();
    },
  });
  return { lines, stream };
}

describe('createLogger', () => {
  it('writes JSON with the service name, ISO time and a text level', () => {
    const { lines, stream } = capture();
    createLogger({ service: 'audit-service', destination: stream }).info('booted');

    expect(lines[0]).toMatchObject({ service: 'audit-service', level: 'info', message: 'booted' });
    expect(typeof lines[0]?.time).toBe('string');
  });

  it.each([
    ['password', { user: { password: 'hunter2' } }],
    ['email', { patient: { email: 'tolu@example.com' } }],
    ['assessment answers', { session: { answers: [{ q: 'goal', a: 'lose weight' }] } }],
    ['weight', { entry: { weightKg: 97.9 } }],
    ['transcript', { call: { transcript: 'I skip breakfast' } }],
    ['sign-in code', { attempt: { verificationCode: '123456' } }],
  ])('redacts %s', (_label, payload) => {
    const { lines, stream } = capture();
    createLogger({ service: 'test', destination: stream }).info(payload, 'event');

    const serialised = JSON.stringify(lines[0]);
    expect(serialised).toContain(REDACTED);
    expect(serialised).not.toMatch(/hunter2|tolu@example\.com|lose weight|97\.9|skip breakfast|123456/);
  });

  it('redacts the authorization header on requests', () => {
    const { lines, stream } = capture();
    createLogger({ service: 'test', destination: stream }).info({
      req: { headers: { authorization: 'Bearer x' } },
    });
    expect(JSON.stringify(lines[0])).not.toContain('Bearer x');
  });
});

describe('createLogger defaults', () => {
  it('builds a stdout logger at info level when no destination or level is given', () => {
    const logger = createLogger({ service: 'svc' });
    expect(logger.level).toBe('info');
  });
});

describe('resolveCorrelationId', () => {
  const req = (header?: string | string[]) =>
    ({ headers: { 'x-request-id': header } }) as unknown as IncomingMessage;

  it('reuses a well-formed incoming request ID', () => {
    expect(resolveCorrelationId(req('req-1234abcd'))).toBe('req-1234abcd');
  });

  it('takes the first value when the header is repeated', () => {
    expect(resolveCorrelationId(req(['req-aaaaaaaa', 'req-bbbbbbbb']))).toBe('req-aaaaaaaa');
  });

  it.each([undefined, 'short', 'has spaces in it', 'x'.repeat(200), 'bad\nnewline-injection'])(
    'mints a new UUID for a missing or unsafe value (%p)',
    (value) => {
      expect(resolveCorrelationId(req(value))).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});
