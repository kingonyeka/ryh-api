import { Writable } from 'node:stream';
import { pino } from 'pino';
import { createLogger, REDACTED_PATHS } from './index';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  return { lines, stream };
}

describe('createLogger', () => {
  it('defaults to info and accepts another level', () => {
    expect(createLogger({ service: 'identity' }).level).toBe('info');
    expect(createLogger({ service: 'identity', level: 'warn' }).level).toBe('warn');
  });

  it('redacts secrets in logged objects', () => {
    const { lines, stream } = capture();
    const logger = pino({ redact: { paths: REDACTED_PATHS, censor: '[redacted]' } }, stream);
    logger.info({ body: { email: 'a@b.com', password: 'hunter2', code: '123456' } }, 'sign-in');
    expect(lines[0]).toMatchObject({
      body: { email: 'a@b.com', password: '[redacted]', code: '[redacted]' },
    });
  });
});
