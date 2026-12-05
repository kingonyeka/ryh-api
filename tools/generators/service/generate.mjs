#!/usr/bin/env node
/**
 * Service generator.
 *
 *   pnpm gen:service --all          scaffold every service in services.json
 *   pnpm gen:service identity       scaffold one service
 *   pnpm gen:service --docs-only    regenerate READMEs, docs index and gateway config only
 *
 * Source code files are created only if missing (never overwritten), so it is safe to
 * re-run after a service has real code. READMEs, the docs index and the Kong config are
 * always regenerated from services.json, so documentation cannot drift from the manifest.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { services } = JSON.parse(readFileSync(join(here, 'services.json'), 'utf8'));

const args = process.argv.slice(2);
const docsOnly = args.includes('--docs-only');
const all = args.includes('--all') || docsOnly;
const selected = all ? services : services.filter((s) => args.includes(s.name));
if (selected.length === 0) {
  console.error('Usage: pnpm gen:service <name>|--all|--docs-only');
  process.exit(1);
}

const json = (o) => `${JSON.stringify(o, null, 2)}\n`;

function write(path, content, { overwrite = false } = {}) {
  const full = join(root, path);
  if (!overwrite && existsSync(full)) return false;
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return true;
}

const AUTH_LABEL = {
  public: 'Public',
  patient: 'Patient',
  staff: 'Staff (any role)',
  any: 'Signed in (patient or staff)',
  service: 'Service token (internal only)',
  signature: 'Provider signature',
};
const authLabel = (a) => (a.startsWith('staff:') ? `Staff · \`${a.slice(6)}\`` : (AUTH_LABEL[a] ?? a));

// ---------------------------------------------------------------- source templates

const packageJson = (s) => ({
  name: `@ryh/${s.name}-service`,
  version: '0.1.0',
  private: true,
  description: `${s.title} microservice`,
  main: 'dist/main.js',
  files: ['dist'],
  scripts: {
    build: 'tsc -p tsconfig.build.json',
    start: 'node dist/main.js',
    dev: 'node --env-file-if-exists=../../.env --env-file-if-exists=.env --watch --require ts-node/register/transpile-only src/main.ts',
    typecheck: 'tsc -p tsconfig.json --noEmit',
    lint: 'eslint src test',
    test: 'jest',
    'test:cov': 'jest --coverage',
    clean: 'rm -rf dist coverage',
  },
  dependencies: {
    '@nestjs/common': '^11.0.0',
    '@nestjs/core': '^11.0.0',
    '@nestjs/platform-express': '^11.0.0',
    '@nestjs/swagger': '^11.0.0',
    '@ryh/auth': 'workspace:*',
    '@ryh/config': 'workspace:*',
    '@ryh/contracts': 'workspace:*',
    '@ryh/errors': 'workspace:*',
    '@ryh/health': 'workspace:*',
    '@ryh/idempotency': 'workspace:*',
    '@ryh/logger': 'workspace:*',
    '@ryh/messaging': 'workspace:*',
    'class-transformer': '^0.5.1',
    'class-validator': '^0.14.1',
    helmet: '^8.0.0',
    'reflect-metadata': '^0.2.2',
    rxjs: '^7.8.1',
    zod: '^3.24.1',
  },
  devDependencies: {
    '@nestjs/testing': '^11.0.0',
    '@ryh/testing': 'workspace:*',
  },
});

const tsconfig = {
  extends: '../../tsconfig.base.json',
  compilerOptions: { outDir: 'dist', rootDir: '.', tsBuildInfoFile: 'dist/.tsbuildinfo' },
  include: ['src/**/*.ts', 'test/**/*.ts'],
};
const tsconfigBuild = {
  extends: './tsconfig.json',
  compilerOptions: { rootDir: 'src' },
  include: ['src/**/*.ts'],
  exclude: ['src/**/*.spec.ts'],
};

const jestConfig = (s) => `import type { Config } from 'jest';

const config: Config = {
  displayName: '@ryh/${s.name}-service',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testRegex: '.*\\\\.spec\\\\.ts$',
  transform: { '^.+\\\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }] },
  collectCoverageFrom: ['src/**/*.ts', '!src/main.ts'],
  coverageThreshold: { global: { branches: 80, functions: 80, lines: 80, statements: 80 } },
};

export default config;
`;

const configTs = (s) => {
  const keys = s.env.map((k) => `  ${k}: z.string().min(1).optional(),`).join('\n');
  return `import { baseConfigSchema, loadConfig } from '@ryh/config';
import { z } from 'zod';

/**
 * ${s.title} configuration. Provider keys are optional until the integration that uses
 * them is implemented; make each one required (remove .optional()) in the same pull
 * request that starts using it, so a missing secret fails the deploy on boot.
 */
export const configSchema = baseConfigSchema.extend({
  SERVICE_NAME: z.string().default('${s.name}-service'),
  PORT: z.coerce.number().int().default(${s.port}),
${keys}
});

export type AppConfig = z.infer<typeof configSchema>;

export const readConfig = (env: Record<string, string | undefined> = process.env): AppConfig =>
  loadConfig(configSchema, env);
`;
};

const appModuleTs = (s) => `import { type DynamicModule, Module } from '@nestjs/common';
import { AuthModule, type TokenVerifier } from '@ryh/auth';
import { HealthModule } from '@ryh/health';
import { RyhLoggerModule } from '@ryh/logger';

import { type AppConfig } from './config';
import { MetaController } from './meta/meta.controller';
import { SERVICE_INFO, type ServiceInfo } from './meta/service-info';

export interface AppModuleOverrides {
  /** Tests inject a verifier backed by a local key pair instead of the remote JWKS. */
  tokenVerifier?: TokenVerifier;
}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, overrides: AppModuleOverrides = {}): DynamicModule {
    const info: ServiceInfo = { service: config.SERVICE_NAME, title: '${s.title}', phase: ${s.phase} };
    return {
      module: AppModule,
      imports: [
        RyhLoggerModule.forRoot({ service: config.SERVICE_NAME, level: config.LOG_LEVEL }),
        // Dependency checks (postgres, redis, rabbitmq) are registered here as each is wired in.
        HealthModule.forRoot(),
        overrides.tokenVerifier
          ? AuthModule.withVerifier(overrides.tokenVerifier)
          : AuthModule.forRoot({ issuer: config.AUTH_ISSUER, audience: config.AUTH_AUDIENCE, jwks: config.AUTH_JWKS_URL }),
      ],
      controllers: [MetaController],
      providers: [{ provide: SERVICE_INFO, useValue: info }],
    };
  }
}
`;

const serviceInfoTs = `export interface ServiceInfo {
  service: string;
  title: string;
  phase: number;
}

export const SERVICE_INFO = Symbol('SERVICE_INFO');
`;

const metaControllerTs = (s) => `import { Controller, Get, Inject } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentPrincipal, type Principal, Public } from '@ryh/auth';

import { SERVICE_INFO, type ServiceInfo } from './service-info';

@ApiTags('meta')
@Controller({ path: '${s.prefix}/meta', version: '1' })
export class MetaController {
  constructor(@Inject(SERVICE_INFO) private readonly info: ServiceInfo) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Service name, title and delivery phase (used by gateway smoke tests)' })
  @ApiOkResponse({ description: 'Service information' })
  meta(): ServiceInfo {
    return this.info;
  }

  @Get('whoami')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Echo the verified caller (proves the auth guard is wired)' })
  whoami(@CurrentPrincipal() principal: Principal): Pick<Principal, 'sub' | 'kind'> {
    return { sub: principal.sub, kind: principal.kind };
  }
}
`;

const bootstrapTs = (
  s,
) => `import { type INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ProblemDetailsFilter } from '@ryh/errors';
import helmet from 'helmet';

/**
 * Production middleware, shared by main.ts and the tests so both run the same stack.
 */
export function configureApp(app: INestApplication, { swagger }: { swagger: boolean }): INestApplication {
  app.use(helmet());
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableShutdownHooks();

  if (swagger) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('${s.title} API')
        .setDescription('${s.summary.replace(/'/g, "\\'")}')
        .setVersion('1')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/openapi.json' });
  }
  return app;
}
`;

const mainTs = `import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@ryh/logger';

import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { readConfig } from './config';

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await NestFactory.create(AppModule.forRoot(config), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  configureApp(app, { swagger: config.NODE_ENV !== 'production' });
  await app.listen(config.PORT, '0.0.0.0');
}

void bootstrap();
`;

const componentSpec = (s) => `import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createTestTokens, TEST_AUDIENCE, TEST_ISSUER, type TestTokens } from '@ryh/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { readConfig } from '../src/config';

const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://ryh:ryh@localhost:5432/${s.name.replace(/-/g, '_')}',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  AUTH_ISSUER: TEST_ISSUER,
  AUTH_AUDIENCE: TEST_AUDIENCE,
};

describe('${s.title} service (component)', () => {
  let app: INestApplication;
  let tokens: TestTokens;

  beforeAll(async () => {
    tokens = await createTestTokens();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv), { tokenVerifier: tokens.verifier })],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }), { swagger: true });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('defaults to its own service name and port', () => {
    const config = readConfig(testEnv);
    expect(config.SERVICE_NAME).toBe('${s.name}-service');
    expect(config.PORT).toBe(${s.port});
  });

  it('GET /health/live answers 200 for the liveness probe', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });

  it('GET /health/ready answers 200 when dependencies are up', async () => {
    await request(app.getHttpServer()).get('/health/ready').expect(200);
  });

  it('GET /v1/${s.prefix}/meta is public and reports the service', async () => {
    const res = await request(app.getHttpServer()).get('/v1/${s.prefix}/meta').expect(200);
    expect(res.body).toEqual({ service: '${s.name}-service', title: '${s.title}', phase: ${s.phase} });
  });

  it('denies by default: protected routes need a token', async () => {
    const res = await request(app.getHttpServer()).get('/v1/${s.prefix}/meta/whoami').expect(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('accepts a valid token', async () => {
    const token = await tokens.issue({ sub: 'usr_1', kind: 'patient' });
    const res = await request(app.getHttpServer())
      .get('/v1/${s.prefix}/meta/whoami')
      .set('Authorization', \`Bearer \${token}\`)
      .expect(200);
    expect(res.body).toEqual({ sub: 'usr_1', kind: 'patient' });
  });

  it('sets security headers', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('serves the OpenAPI document', async () => {
    const res = await request(app.getHttpServer()).get('/docs/openapi.json').expect(200);
    expect(res.body.info.title).toBe('${s.title} API');
  });

  it('does not expose API docs when swagger is off (production)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv), { tokenVerifier: tokens.verifier })],
    }).compile();
    const prod = configureApp(moduleRef.createNestApplication({ logger: false }), { swagger: false });
    await prod.init();
    await request(prod.getHttpServer()).get('/docs/openapi.json').expect(404);
    await prod.close();
  });

  it('builds the production token verifier from config when no override is given', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(readConfig(testEnv))] }).compile();
    const real = moduleRef.createNestApplication({ logger: false });
    await real.init();
    await request(real.getHttpServer()).get('/health/live').expect(200);
    await real.close();
  });
});
`;

// ---------------------------------------------------------------- docs templates

function serviceReadme(s) {
  const phaseText = [
    'Phase 0 · Foundations',
    'Phase 1 · Consulting',
    'Phase 2 · Coaching program',
    'Phase 3 · Streaming and scale',
  ][s.phase];
  const endpoints = s.endpoints
    .map((e) => `| \`${e.m}\` | \`${e.p}\` | ${e.d} | ${authLabel(e.auth)} | ${e.idem ? 'Yes' : '—'} |`)
    .join('\n');
  const list = (items) =>
    items.length
      ? items.map((i) => `- ${i === '*' ? 'Every event (audit trail)' : `\`${i}\``}`).join('\n')
      : '- None';
  const env = s.env.length
    ? s.env
        .map((k) => `| \`${k}\` | Provider or service setting (required once the integration ships) |`)
        .join('\n')
    : '| — | No service-specific settings yet |';

  return `<!-- Generated from tools/generators/service/services.json — edit the manifest, then run \`pnpm gen:service --docs-only\`. -->
# ${s.title} service

\`@ryh/${s.name}-service\` · port \`${s.port}\` · ${phaseText}${s.healthData ? ' · **holds health data**' : ''}

${s.summary}

## Responsibilities and data

| | |
| --- | --- |
| Owns | ${s.owns.join('; ')} |
| Database | \`${s.name.replace(/-/g, '_')}\` (its own PostgreSQL database; no other service reads it) |
| Designs | ${s.screens.join(', ')} |

## Endpoints

All public routes go through the API gateway at \`/v1/${s.prefix}/…\`. \`/internal/…\` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: \`http://localhost:${s.port}/docs\` (OpenAPI JSON at \`/docs/openapi.json\`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| \`GET\` | \`/health/live\` | Liveness probe (process up) | Public | — |
| \`GET\` | \`/health/ready\` | Readiness probe (dependencies up) | Public | — |
| \`GET\` | \`/v1/${s.prefix}/meta\` | Service name, title and phase | Public | — |
${endpoints}

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (\`application/problem+json\`) with a stable \`code\`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

${list(s.publishes)}

**Consumes** (idempotently, through its inbox)

${list(s.consumes)}

Payload schemas live in [\`@ryh/contracts\`](../../packages/contracts/src). ${s.healthData ? "Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions." : ''}

## Configuration

Shared settings (\`DATABASE_URL\`, \`REDIS_URL\`, \`RABBITMQ_URL\`, \`AUTH_*\`, \`LOG_LEVEL\`, \`PORT\`) are described in [\`.env.example\`](../../.env.example).

| Variable | Purpose |
| --- | --- |
${env}

## Run and test

\`\`\`bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/${s.name}-service dev        # http://localhost:${s.port}
pnpm --filter @ryh/${s.name}-service test       # unit + component tests
pnpm --filter @ryh/${s.name}-service test:cov   # with the 80% coverage gate
\`\`\`
`;
}

function docsIndex() {
  const rows = services
    .map(
      (s) =>
        `| [${s.title}](../../apps/${s.name}-service/README.md) | ${s.port} | \`/v1/${s.prefix}\` | ${s.phase} | ${s.healthData ? 'Yes' : '—'} | ${s.endpoints.length + 3} |`,
    )
    .join('\n');
  return `<!-- Generated from tools/generators/service/services.json — run \`pnpm gen:service --docs-only\`. -->
# Service catalogue

${services.length} microservices. Each owns its data and is built, deployed and scaled on its own. Click a service for its endpoints, events and configuration.

| Service | Port | Gateway prefix | Phase | Health data | Endpoints |
| --- | --- | --- | --- | --- | --- |
${rows}

See [architecture overview](../architecture/overview.md) for how they talk to each other.
`;
}

function kongConfig() {
  const svc = services
    .map(
      (s) => `  - name: ${s.name}-service
    url: http://${s.name}-service:${s.port}
    connect_timeout: 2000
    read_timeout: 10000
    write_timeout: 10000
    retries: 0 # services decide what is safe to retry (idempotency)
    routes:
      - name: ${s.name}-public
        paths: ["/v1/${s.prefix}"]
        strip_path: false
${
  s.endpoints.some((e) => e.p.startsWith('/webhooks/'))
    ? `      - name: ${s.name}-webhooks
        paths: [${s.endpoints
          .filter((e) => e.p.startsWith('/webhooks/'))
          .map((e) => `"${e.p}"`)
          .join(', ')}]
        strip_path: false
        plugins:
          - name: rate-limiting
            config: { minute: 600, policy: local }
`
    : ''
}${
        s.name === 'identity'
          ? `      - name: identity-jwks
        paths: ["/.well-known/jwks.json"]
        strip_path: false
`
          : ''
      }`,
    )
    .join('');

  return `# Generated from tools/generators/service/services.json — run \`pnpm gen:service --docs-only\`.
# Kong declarative config (DB-less). /internal/* routes are deliberately NOT exposed.
_format_version: "3.0"
_transform: true

services:
${svc}
plugins:
  - name: correlation-id
    config: { header_name: x-request-id, generator: uuid, echo_downstream: true }
  - name: request-size-limiting
    config: { allowed_payload_size: 2, size_unit: megabytes }
  - name: rate-limiting
    config: { minute: 300, policy: local, limit_by: ip }
  - name: cors
    config:
      origins: ["http://localhost:3000", "http://localhost:3100"]
      methods: [GET, POST, PUT, PATCH, DELETE, OPTIONS]
      headers: [Authorization, Content-Type, Idempotency-Key, x-request-id]
      exposed_headers: [x-request-id, Idempotent-Replayed, Retry-After]
      credentials: true
      max_age: 600
  - name: response-transformer
    config:
      add:
        headers:
          - "Strict-Transport-Security: max-age=63072000; includeSubDomains; preload"
          - "X-Content-Type-Options: nosniff"
          - "Referrer-Policy: no-referrer"
      remove:
        headers: [X-Powered-By, Server]
`;
}

function appsCompose() {
  const svc = services
    .map((s) => {
      const db = s.name.replace(/-/g, '_');
      return `  ${s.name}-service:
    build:
      context: ../..
      dockerfile: infra/docker/service.Dockerfile
      args: { SERVICE: ${s.name}, PORT: "${s.port}" }
    environment:
      NODE_ENV: development
      LOG_LEVEL: info
      PORT: "${s.port}"
      DATABASE_URL: postgres://${db}:${db}_local_only@postgres:5432/${db}
      REDIS_URL: redis://redis:6379
      RABBITMQ_URL: amqp://ryh:ryh_local_only@rabbitmq:5672
      AUTH_JWKS_URL: http://identity-service:3001/.well-known/jwks.json
      AUTH_ISSUER: http://identity-service:3001
      AUTH_AUDIENCE: ryh-api
    ports: ["${s.port}:${s.port}"]
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
      rabbitmq: { condition: service_healthy }
`;
    })
    .join('');
  return `# Generated from tools/generators/service/services.json — run \`pnpm gen:service --docs-only\`.
# Every microservice in a container, on top of docker-compose.yml:
#   docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.apps.yml up --build
services:
${svc}`;
}

function eventsDoc() {
  const producerOf = {};
  for (const s of services) for (const e of s.publishes) producerOf[e] = s;
  const consumersOf = {};
  for (const s of services)
    for (const e of s.consumes) {
      if (e === '*') continue;
      (consumersOf[e] ??= []).push(s);
    }
  const rows = Object.keys(producerOf)
    .sort()
    .map((e) => {
      const consumers = (consumersOf[e] ?? []).map((c) => c.title);
      consumers.push('Audit');
      return `| \`${e}\` | ${producerOf[e].title} | ${consumers.join(', ')} |`;
    })
    .join('\n');

  const id = (s) => s.name.replace(/-/g, '_');
  const pairs = {};
  for (const [event, consumers] of Object.entries(consumersOf)) {
    const producer = producerOf[event];
    if (!producer) continue;
    for (const c of consumers) (pairs[`${id(producer)}|${id(c)}`] ??= []).push(event);
  }
  const nodes = services
    .filter((s) => s.name !== 'audit')
    .map((s) => `    ${id(s)}["${s.title}"]`)
    .join('\n');
  const edges = Object.entries(pairs)
    .map(([key, events]) => {
      const [a, b] = key.split('|');
      const label =
        events.length > 2 ? `${events.slice(0, 2).join(', ')} +${events.length - 2}` : events.join(', ');
      return `    ${a} -- "${label}" --> ${b}`;
    })
    .join('\n');

  return `<!-- Generated from tools/generators/service/services.json — run \`pnpm gen:service --docs-only\`. -->
# Events

Services change each other's state only through events (or the owning service's API). Every event is published through the producer's **transactional outbox** and consumed **idempotently** through the consumer's inbox, so it is delivered at least once and processed exactly once. The Audit service consumes every event.

## Who sends what to whom

\`\`\`mermaid
flowchart LR
${nodes}
${edges}
\`\`\`

## Event catalogue

| Event | Producer | Consumers |
| --- | --- | --- |
${rows}

Envelope fields, versioning and naming rules: [communication](communication.md#events). Payload schemas: [\`@ryh/contracts\`](../../packages/contracts/src).
`;
}

const ENVIRONMENTS = {
  dev: { replicas: 1, autoscaling: false, logLevel: 'debug' },
  staging: { replicas: 2, autoscaling: false, logLevel: 'info' },
  production: { replicas: 2, autoscaling: true, logLevel: 'info' },
};

function helmValues(s, envName) {
  const e = ENVIRONMENTS[envName];
  return `# Generated from tools/generators/service/services.json — CD updates image.tag only.
service:
  name: ${s.name}
  port: ${s.port}
image:
  tag: "" # set by CD to the git SHA
replicaCount: ${e.replicas}
autoscaling:
  enabled: ${e.autoscaling}
env:
  NODE_ENV: ${envName === 'dev' ? 'development' : envName}
  LOG_LEVEL: ${e.logLevel}
  AUTH_AUDIENCE: ryh-api
  AUTH_ISSUER: https://auth.${envName === 'production' ? '' : `${envName}.`}reclaimyourhealth.com
  AUTH_JWKS_URL: http://identity-service.${envName}.svc.cluster.local:3001/.well-known/jwks.json
externalSecret:
  keys: [DATABASE_URL, REDIS_URL, RABBITMQ_URL${s.env.length ? `, ${s.env.join(', ')}` : ''}]
`;
}

// ---------------------------------------------------------------- run

let created = 0;
for (const s of selected) {
  const dir = `apps/${s.name}-service`;
  if (!docsOnly) {
    const files = {
      [`${dir}/package.json`]: json(packageJson(s)),
      [`${dir}/tsconfig.json`]: json(tsconfig),
      [`${dir}/tsconfig.build.json`]: json(tsconfigBuild),
      [`${dir}/jest.config.ts`]: jestConfig(s),
      [`${dir}/src/config.ts`]: configTs(s),
      [`${dir}/src/app.module.ts`]: appModuleTs(s),
      [`${dir}/src/bootstrap.ts`]: bootstrapTs(s),
      [`${dir}/src/main.ts`]: mainTs,
      [`${dir}/src/meta/service-info.ts`]: serviceInfoTs,
      [`${dir}/src/meta/meta.controller.ts`]: metaControllerTs(s),
      [`${dir}/test/app.component.spec.ts`]: componentSpec(s),
    };
    for (const [path, content] of Object.entries(files)) if (write(path, content)) created += 1;
  }
  write(`${dir}/README.md`, serviceReadme(s), { overwrite: true });
}
write('docs/services/README.md', docsIndex(), { overwrite: true });
write('docs/architecture/events.md', eventsDoc(), { overwrite: true });
write('infra/gateway/kong.yml', kongConfig(), { overwrite: true });
write('infra/docker/docker-compose.apps.yml', appsCompose(), { overwrite: true });
for (const s of services) {
  for (const envName of Object.keys(ENVIRONMENTS)) {
    write(`infra/k8s/values/${envName}/${s.name}.yaml`, helmValues(s, envName), { overwrite: true });
  }
}

console.log(
  `${selected.length} service(s): ${created} source files created; READMEs, docs index and gateway config regenerated.`,
);
