import { Writable } from 'node:stream';
import { pino } from 'pino';
import {
  createLogger,
  REDACTED_PATHS,
  scrubUrl,
  setErrorReporter,
  toErrorReport,
  type ErrorReport,
} from './index';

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

describe('error reporting', () => {
  afterEach(() => setErrorReporter(undefined));

  it('hands error and fatal logs to the reporter, never anything quieter', () => {
    const reports: ErrorReport[] = [];
    setErrorReporter((report) => reports.push(report));
    const { stream } = capture();
    const logger = createLogger({ service: 'comms', destination: stream });
    logger.info('fine');
    logger.warn({ eventId: 'e1' }, 'retrying');
    const err = new Error('boom');
    logger.error(
      {
        err,
        eventId: 'e1',
        type: 't',
        queue: 'q',
        attempts: 5,
        userId: 'u1',
        body: { email: 'a@b.c' },
      },
      'Event failed',
    );
    logger.fatal(err, 'Crashed');
    logger.error('Plain message');
    logger.error({ res: { statusCode: 500 }, responseTime: 3, err }, 'request errored');
    expect(reports).toEqual([
      {
        service: 'comms',
        err,
        message: 'Event failed',
        context: { eventId: 'e1', type: 't', queue: 'q', attempts: 5, userId: 'u1' },
        level: 'error',
      },
      { service: 'comms', err, message: 'Crashed', context: {}, level: 'fatal' },
      { service: 'comms', message: 'Plain message', context: {}, level: 'error' },
    ]);
  });

  it('keeps logging when the reporter fails', () => {
    setErrorReporter(() => {
      throw new Error('Sentry down');
    });
    const { lines, stream } = capture();
    createLogger({ service: 'video', destination: stream }).error('still logged');
    expect(lines[0]).toMatchObject({ level: 'error', msg: 'still logged' });
  });

  it('reads the error from `error` too, and ignores odd arguments', () => {
    expect(toErrorReport('x', [{ error: 'e', nested: { a: 1 } }], 'error')).toEqual({
      service: 'x',
      err: 'e',
      message: undefined,
      context: {},
      level: 'error',
    });
    expect(toErrorReport('x', [42], 'error')).toEqual({
      service: 'x',
      message: undefined,
      context: {},
      level: 'error',
    });
  });

  it("redacts Kong's secret and guests' tokens from request logs", () => {
    const { lines, stream } = capture();
    createLogger({ service: 'identity', destination: stream }).info({
      req: {
        headers: {
          'x-gateway-secret': 's',
          'x-order-token': 'o',
          'x-booking-token': 'b',
          'x-assessment-token': 'a',
          accept: '*/*',
        },
      },
    });
    expect(lines[0]).toMatchObject({
      req: {
        headers: {
          'x-gateway-secret': '[redacted]',
          'x-order-token': '[redacted]',
          'x-booking-token': '[redacted]',
          'x-assessment-token': '[redacted]',
          accept: '*/*',
        },
      },
    });
  });
});

describe('scrubUrl', () => {
  it('hides the calendar link, tokens and search terms, and keeps the rest', () => {
    expect(scrubUrl('/v1/calendar/abc123.ics')).toBe('/v1/calendar/[redacted]');
    expect(scrubUrl('/v1/admin/orders?q=lee%40x.com&page=2&status=paid')).toBe(
      '/v1/admin/orders?q=[redacted]&page=2&status=paid',
    );
    expect(scrubUrl('/cb?code=1&state=2&flag&%E0%A4%A=1')).toBe(
      '/cb?code=[redacted]&state=[redacted]&flag&%E0%A4%A=1',
    );
    expect(scrubUrl('/v1/videos')).toBe('/v1/videos');
  });
});
