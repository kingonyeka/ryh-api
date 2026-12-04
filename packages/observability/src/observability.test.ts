import { Writable } from 'node:stream';
import { createLogger, setErrorReporter, toErrorReport } from '@ryh/logger';
import {
  createProductAnalytics,
  noAnalytics,
  toAnalyticsEvent,
  type AnalyticsClient,
} from './analytics';
import { loadObservabilityConfig, parseHeaders } from './config';
import { createSentryReporter, installErrorReporter, type SentryLike } from './errors';
import {
  observabilityStatus,
  productAnalytics,
  reportFatalError,
  resetObservabilityForTests,
  shutdownObservability,
  startObservability,
} from './index';
import {
  diagLogger,
  incomingUrlAttributes,
  isHealthCheck,
  monitoringHosts,
  ownCallFilters,
  resourceAttributes,
} from './telemetry';

/** Hides the start-up lines (stdout) and the SDK's export errors in tests (stderr). */
const quietly = () => {
  jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
};

afterEach(async () => {
  await shutdownObservability();
  resetObservabilityForTests();
  installErrorReporter(undefined);
  jest.restoreAllMocks();
});

describe('settings', () => {
  it('turns everything off when nothing is set', () => {
    const { config, problems } = loadObservabilityConfig({});
    expect(config).toMatchObject({
      DEPLOY_ENV: 'local',
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
      OTEL_TRACES_SAMPLE_RATE: 1,
      OTEL_LOGS_ENABLED: true,
      POSTHOG_HOST: 'https://eu.i.posthog.com',
    });
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(config.SENTRY_DSN).toBeUndefined();
    expect(problems).toEqual([]);
  });

  it('treats blank values as unset and ignores only the wrong ones', () => {
    const { config, problems } = loadObservabilityConfig({
      SENTRY_DSN: '   ',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'not a url',
      OTEL_TRACES_SAMPLE_RATE: '0.25',
      OTEL_LOGS_ENABLED: 'false',
      POSTHOG_API_KEY: 'phc_x',
    });
    expect(config.SENTRY_DSN).toBeUndefined();
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(config.OTEL_TRACES_SAMPLE_RATE).toBe(0.25);
    expect(config.OTEL_LOGS_ENABLED).toBe(false);
    expect(config.POSTHOG_API_KEY).toBe('phc_x');
    expect(problems).toEqual([expect.stringContaining('OTEL_EXPORTER_OTLP_ENDPOINT')]);
  });

  it("reads Grafana's header format", () => {
    expect(parseHeaders('Authorization=Basic%20abc%3D%3D, X-Scope=tenant-1')).toEqual({
      Authorization: 'Basic abc==',
      'X-Scope': 'tenant-1',
    });
    expect(parseHeaders('Bad=%E0%A4%A,=nokey,novalue')).toEqual({ Bad: '%E0%A4%A' });
    expect(parseHeaders(undefined)).toEqual({});
  });
});

describe('what traces record', () => {
  it('never keeps the calendar link or search terms', () => {
    expect(incomingUrlAttributes({ url: '/v1/calendar/secret.ics' })).toEqual({
      'url.path': '/v1/calendar/[redacted]',
    });
    expect(incomingUrlAttributes({ url: '/v1/admin/orders?q=lee%40x.com&page=2' })).toEqual({
      'url.path': '/v1/admin/orders',
      'url.query': 'q=[redacted]&page=2',
    });
    expect(incomingUrlAttributes({})).toEqual({ 'url.path': '/' });
  });

  it('skips health checks', () => {
    expect(isHealthCheck({ url: '/health/ready' })).toBe(true);
    expect(isHealthCheck({ url: '/v1/videos' })).toBe(false);
    expect(isHealthCheck({})).toBe(false);
  });

  it('groups each environment under its own namespace', () => {
    expect(
      resourceAttributes({ service: 'video', version: 'abc', environment: 'staging' }),
    ).toEqual({
      'service.name': 'video',
      'service.namespace': 'ryh-staging',
      'service.version': 'abc',
      'deployment.environment.name': 'staging',
    });
    process.env.RENDER_INSTANCE_ID = 'srv-1';
    expect(
      resourceAttributes({ service: 'video', version: 'abc', environment: 'staging' }),
    ).toMatchObject({ 'service.instance.id': 'srv-1' });
    delete process.env.RENDER_INSTANCE_ID;
  });

  it("doesn't trace calls to the monitoring tools themselves", () => {
    const { config } = loadObservabilityConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.grafana.net/otlp',
      SENTRY_DSN: 'https://key@o1.ingest.sentry.io/2',
      POSTHOG_API_KEY: 'phc_x',
    });
    expect([...monitoringHosts(config)]).toEqual([
      'otlp.grafana.net',
      'o1.ingest.sentry.io',
      'eu.i.posthog.com',
    ]);
    const ignore = ownCallFilters(config);
    expect(ignore.http({ hostname: 'o1.ingest.sentry.io' })).toBe(true);
    expect(ignore.http({ host: 'api.stripe.com', port: 443 })).toBe(false);
    expect(ignore.http({})).toBe(false);
    expect(ignore.fetch({ origin: 'https://eu.i.posthog.com' })).toBe(true);
    expect(ignore.fetch({ origin: 'https://api.vimeo.com' })).toBe(false);
    expect(ignore.fetch({ origin: 'not a url' })).toBe(false);
  });

  it("writes the SDK's own problems to stderr as JSON", () => {
    const write = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const log = diagLogger('identity');
    log.error('export failed', 503);
    log.warn('slow');
    log.info('started');
    log.debug('x');
    log.verbose('y');
    expect(write).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject({
      level: 'error',
      service: 'identity',
      msg: 'OpenTelemetry: export failed',
      details: '503',
    });
  });
});

describe('startObservability', () => {
  it('starts nothing without settings, and says so', () => {
    const write = quietly();
    const status = startObservability({ service: 'identity' }, {});
    expect(status).toEqual({
      service: 'identity',
      environment: 'local',
      version: 'dev',
      telemetry: false,
      errors: false,
      analytics: false,
      problems: [],
    });
    expect(String(write.mock.calls[0]?.[0])).toContain('"msg":"Monitoring"');
    expect(productAnalytics()).toBe(noAnalytics);
    // Started once per process.
    expect(startObservability({ service: 'other' }, {})).toBe(status);
    expect(observabilityStatus()).toBe(status);
  });

  it('starts every part when configured, and stops cleanly', async () => {
    quietly();
    const status = startObservability(
      { service: 'commerce' },
      {
        DEPLOY_ENV: 'staging',
        RENDER_GIT_COMMIT: '0123456789abcdef0123',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9/otlp/',
        OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
        OTEL_LOGS_ENABLED: 'false',
        SENTRY_DSN: 'http://key@127.0.0.1:9/1',
        POSTHOG_API_KEY: 'phc_test',
        POSTHOG_HOST: 'http://127.0.0.1:9',
      },
    );
    expect(status).toMatchObject({
      version: '0123456789ab',
      environment: 'staging',
      telemetry: true,
      errors: true,
      analytics: true,
    });
    expect(productAnalytics()).not.toBe(noAnalytics);
    await reportFatalError(new Error('could not start'));
    await shutdownObservability();
  });

  it('starts the protobuf exporters by default', async () => {
    quietly();
    const status = startObservability(
      { service: 'comms' },
      { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9/otlp' },
    );
    expect(status.telemetry).toBe(true);
    await shutdownObservability();
  });

  it('lists wrong settings instead of failing', () => {
    const write = quietly();
    const status = startObservability({ service: 'video' }, { SENTRY_DSN: 'nope' });
    expect(status.errors).toBe(false);
    expect(status.problems).toEqual([expect.stringContaining('SENTRY_DSN')]);
    expect(
      write.mock.calls.some(([line]) => String(line).includes('Monitoring setting ignored')),
    ).toBe(true);
  });

  it('does nothing on shutdown or fatal errors when never started', async () => {
    await expect(shutdownObservability()).resolves.toBeUndefined();
    await expect(reportFatalError(new Error('x'))).resolves.toBeUndefined();
  });
});

describe('errors to Sentry', () => {
  const sentry = () => ({
    captureException: jest.fn() as unknown as SentryLike['captureException'],
    captureMessage: jest.fn() as unknown as SentryLike['captureMessage'],
  });

  it('sends error logs with their error, message and IDs only', () => {
    const fake = sentry();
    const report = createSentryReporter(fake);
    const err = new Error('boom');
    report(
      toErrorReport(
        'comms',
        [
          {
            err,
            eventId: 'e1',
            type: 'commerce.order.paid.v1',
            queue: 'comms.events',
            email: 'a@b.c',
          },
          'Event failed',
        ],
        'error',
      ),
    );
    expect(fake.captureException).toHaveBeenCalledWith(err, {
      level: 'error',
      tags: { service: 'comms', event_type: 'commerce.order.paid.v1', queue: 'comms.events' },
      extra: {
        eventId: 'e1',
        type: 'commerce.order.paid.v1',
        queue: 'comms.events',
        message: 'Event failed',
      },
    });
  });

  it('sends error logs without an Error as messages', () => {
    const fake = sentry();
    const report = createSentryReporter(fake);
    report(toErrorReport('identity', ['Shutdown timed out, forcing exit'], 'fatal'));
    report(toErrorReport('identity', [{ err: 'not an Error', code: 'x' }, 'Odd failure'], 'error'));
    expect(fake.captureMessage).toHaveBeenNthCalledWith(1, 'Shutdown timed out, forcing exit', {
      level: 'fatal',
      tags: { service: 'identity' },
      extra: { message: 'Shutdown timed out, forcing exit' },
    });
    expect(fake.captureMessage).toHaveBeenNthCalledWith(2, 'Odd failure: not an Error', {
      level: 'error',
      tags: { service: 'identity', code: 'x' },
      extra: { code: 'x', message: 'Odd failure' },
    });
  });

  it('is what the logger calls for every error log', () => {
    const reports: unknown[] = [];
    installErrorReporter((report) => reports.push(report));
    const logger = createLogger({
      service: 'video',
      destination: new Writable({ write: (_c, _e, done) => done() }),
    });
    logger.warn('not an error');
    logger.error({ err: new Error('x'), videoId: 'v1' }, 'Upload failed');
    expect(reports).toEqual([
      {
        service: 'video',
        err: new Error('x'),
        message: 'Upload failed',
        context: { videoId: 'v1' },
        level: 'error',
      },
    ]);
    setErrorReporter(undefined);
    logger.error('after');
    expect(reports).toHaveLength(1);
  });
});

describe('product analytics', () => {
  const published = (type: string, payload: Record<string, unknown>) => ({
    id: '0193a3b5-7c1e-7d2a-9f3e-0123456789ab',
    type,
    occurredAt: '2026-12-04T10:00:00.000Z',
    payload,
  });

  it('sends orders without personal details', () => {
    const message = toAnalyticsEvent(
      published('commerce.order.confirmed.v1', {
        orderId: 'o1',
        userId: 'u1',
        email: 'lee@x.com',
        guest: null,
        currency: 'NGN',
        country: 'NG',
        total: 82_350_00,
        paymentPlan: 'installments',
        installmentCount: 3,
        lines: [
          { kind: 'program', name: '12-Week Reset' },
          { kind: 'video', name: 'Masterclass' },
          { kind: 'video' },
        ],
      }),
      'commerce',
    );
    expect(message).toEqual({
      distinctId: 'u1',
      event: 'order_confirmed',
      uuid: '0193a3b5-7c1e-7d2a-9f3e-0123456789ab',
      timestamp: new Date('2026-12-04T10:00:00.000Z'),
      properties: {
        service: 'commerce',
        orderId: 'o1',
        currency: 'NGN',
        country: 'NG',
        total: 82_350_00,
        paymentPlan: 'installments',
        installmentCount: 3,
        products: 'program,video',
        lineCount: 3,
      },
    });
    expect(JSON.stringify(message)).not.toContain('lee@x.com');
  });

  it('counts guests without making a person, and drops what it cannot place', () => {
    expect(
      toAnalyticsEvent(
        published('consultation.booking.confirmed.v1', {
          bookingId: 'b1',
          userId: null,
          visitType: 'fit',
          fullName: 'Lee',
        }),
        'consultation',
      ),
    ).toMatchObject({
      distinctId: 'guest:b1',
      event: 'consultation_booked',
      properties: { bookingId: 'b1', visitType: 'fit', $process_person_profile: false },
    });
    expect(
      toAnalyticsEvent(
        published('consultation.report.published.v1', { reportId: 'r1' }),
        'consultation',
      ),
    ).toBeNull();
    expect(
      toAnalyticsEvent(published('identity.password.changed.v1', { userId: 'u1' }), 'identity'),
    ).toBeNull();
    expect(
      toAnalyticsEvent(
        { ...published('commerce.order.paid.v1', { userId: 'u1' }), id: 'not-a-uuid' },
        'commerce',
      ),
    ).toMatchObject({ uuid: '', properties: { products: '', lineCount: 0 } });
  });

  it('never sends assessment scores or levels', () => {
    const message = toAnalyticsEvent(
      published('consultation.assessment.submitted.v1', {
        assessmentId: 'a1',
        userId: 'u1',
        score: 24,
        level: 'high',
        recommendation: 'strategy-consultation',
      }),
      'consultation',
    );
    expect(message?.properties).toEqual({ service: 'consultation', assessmentId: 'a1' });
  });

  it('captures through the client and never throws', async () => {
    const client: AnalyticsClient = {
      capture: jest.fn(),
      shutdown: jest.fn(() => Promise.resolve()),
    };
    const analytics = createProductAnalytics(client, 'video');
    analytics.track(
      published('video.completed.v1', {
        userId: 'u1',
        videoId: 'v1',
        slug: 'intro',
        title: 'Intro',
      }),
    );
    analytics.track(published('video.completed.v1', { userId: 'u1' }));
    analytics.track({ ...published('video.completed.v1', { userId: 'u1' }), id: 'x' });
    analytics.track(published('unknown.v1', {}));
    expect(client.capture).toHaveBeenCalledTimes(3);
    expect(client.capture).toHaveBeenNthCalledWith(1, {
      distinctId: 'u1',
      event: 'video_completed',
      uuid: '0193a3b5-7c1e-7d2a-9f3e-0123456789ab',
      timestamp: expect.any(Date),
      properties: { service: 'video', videoId: 'v1', slug: 'intro' },
    });
    expect(client.capture).toHaveBeenNthCalledWith(
      3,
      expect.not.objectContaining({ uuid: expect.anything() }),
    );

    (client.capture as jest.Mock).mockImplementation(() => {
      throw new Error('down');
    });
    expect(() => analytics.track(published('video.completed.v1', { userId: 'u1' }))).not.toThrow();
    await analytics.shutdown();
    expect(client.shutdown).toHaveBeenCalledWith(2000);
    await expect(noAnalytics.shutdown()).resolves.toBeUndefined();
    expect(noAnalytics.track(published('video.completed.v1', {}))).toBeUndefined();
  });
});
