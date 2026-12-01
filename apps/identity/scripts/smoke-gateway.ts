/**
 * End-to-end check through the Kong gateway, the way the frontend will use it:
 * CORS, request IDs, then sign up → verify code → set password → /me → refresh → log out.
 *
 * Needs: `pnpm infra:up` (Kong + Postgres) and identity running (`pnpm --filter @ryh/identity dev`).
 * Run:   pnpm --filter @ryh/identity smoke:gateway
 *
 * The sign-up code is read from identity's outbox table, as the comms service will later.
 */
import { randomUUID } from 'node:crypto';
import { createDatabase } from '@ryh/db';
import { silentLogger } from '@ryh/testing';
import { schema } from '../src/db/schema';
import { IdentityEvents } from '../src/shared/events';

const GATEWAY = (process.env.GATEWAY_URL ?? 'http://localhost:8000').replace(/\/$/, '');
const ORIGIN = (process.env.CORS_ORIGINS ?? 'http://localhost:3000').split(',')[0]!.trim();
const DATABASE_URL = process.env.IDENTITY_DATABASE_URL;

/** identity's own address, to prove it refuses requests that skip Kong. Locally :3001. */
const IDENTITY_DIRECT = (
  process.env.IDENTITY_DIRECT_URL ??
  (GATEWAY.includes('localhost') ? `http://localhost:${process.env.PORT ?? '3001'}` : '')
).replace(/\/$/, '');

let failures = 0;

function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures += 1;
  process.stdout.write(`${ok ? '✔' : '✘'} ${label}${!ok && detail ? `\n    ${detail}` : ''}\n`);
  return ok;
}

async function call(
  method: string,
  path: string,
  init: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

/** Exactly one Access-Control-Allow-Origin, equal to the frontend origin (no duplicates). */
function corsOk(headers: Headers) {
  return headers.get('access-control-allow-origin') === ORIGIN;
}

async function main() {
  process.stdout.write(`Gateway: ${GATEWAY}   Origin: ${ORIGIN}\n\n`);
  if (!DATABASE_URL) throw new Error('IDENTITY_DATABASE_URL is not set (is .env present?)');

  // 1. The gateway itself
  const health = await call('GET', '/health');
  check(
    'GET /health answered by Kong',
    health.status === 200 && health.json.status === 'ok',
    `got ${health.status}`,
  );

  // 2. CORS preflight is answered at the edge
  const preflight = await fetch(`${GATEWAY}/v1/auth/login`, {
    method: 'OPTIONS',
    headers: {
      origin: ORIGIN,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  });
  check(
    'CORS preflight allows the frontend origin, with credentials',
    preflight.status < 300 &&
      corsOk(preflight.headers) &&
      preflight.headers.get('access-control-allow-credentials') === 'true',
    `status ${preflight.status}, allow-origin "${preflight.headers.get('access-control-allow-origin')}"`,
  );

  // 3. A normal request: one CORS header, request ID passed through
  const requestId = `smoke-${randomUUID()}`;
  const jwks = await call('GET', '/.well-known/jwks.json', {
    headers: { 'x-request-id': requestId },
  });
  check(
    'GET /.well-known/jwks.json reaches identity',
    jwks.status === 200 && Array.isArray(jwks.json.keys),
    `got ${jwks.status}`,
  );
  check(
    'CORS header sent once (not duplicated by identity)',
    corsOk(jwks.headers),
    `allow-origin "${jwks.headers.get('access-control-allow-origin')}"`,
  );
  check(
    'X-Request-Id is kept end to end',
    jwks.headers.get('x-request-id') === requestId,
    `got "${jwks.headers.get('x-request-id')}"`,
  );

  // identity refuses requests that skip Kong (only when GATEWAY_SECRET is set)
  if (IDENTITY_DIRECT) {
    const direct = await fetch(`${IDENTITY_DIRECT}/.well-known/jwks.json`);
    const body = (await direct.json().catch(() => ({}))) as { code?: string };
    check(
      'Calling identity directly (skipping Kong) is refused',
      direct.status === 403 && body.code === 'gateway_required',
      `got ${direct.status} ${body.code ?? ''}`,
    );
    const health = await fetch(`${IDENTITY_DIRECT}/health/ready`);
    check(
      "identity's health check still answers directly",
      health.status === 200,
      `got ${health.status}`,
    );
  }

  // 4. Sign up through Kong
  const id = `${Date.now()}`.slice(-9);
  const email = `smoke.${id}@example.com`;
  const register = await call('POST', '/v1/auth/register', {
    body: { fullName: 'Smoke Test', email, phone: `+1555${id.slice(-7)}` },
  });
  if (!check('POST /v1/auth/register', register.status === 201, JSON.stringify(register.json)))
    return;
  check(
    'Rate-limit headers are visible to the frontend',
    register.headers.get('ratelimit-remaining') !== null,
  );
  const registrationId = register.json.registrationId as string;

  const database = createDatabase({
    url: DATABASE_URL,
    schema,
    logger: silentLogger(),
    applicationName: 'smoke',
  });
  let code: string | undefined;
  try {
    const { rows } = await database.pool.query<{ code: string }>(
      `select payload ->> 'code' as code from outbox_messages
        where type = $1 and payload ->> 'registrationId' = $2
        order by created_at desc limit 1`,
      [IdentityEvents.registrationCodeRequested, registrationId],
    );
    code = rows[0]?.code;
  } finally {
    await database.close();
  }
  if (!check('Sign-up code found in the outbox', Boolean(code))) return;

  const verify = await call('POST', '/v1/auth/register/verify', { body: { registrationId, code } });
  if (!check('POST /v1/auth/register/verify', verify.status === 200, JSON.stringify(verify.json)))
    return;

  const complete = await call('POST', '/v1/auth/register/complete', {
    body: {
      registrationToken: verify.json.registrationToken,
      password: 'Smoke2026',
      rememberMe: true,
    },
  });
  if (
    !check(
      'POST /v1/auth/register/complete → signed in',
      complete.status === 201,
      JSON.stringify(complete.json),
    )
  )
    return;
  const cookie = complete.headers.get('set-cookie')?.split(';')[0];
  check('Refresh cookie set through the gateway', cookie?.startsWith('ryh_refresh=') === true);

  // 5. Use the session
  const me = await call('GET', '/v1/account/me', {
    headers: { authorization: `Bearer ${complete.json.accessToken as string}` },
  });
  check(
    'GET /v1/account/me with the access token',
    me.status === 200 && me.json.email === email,
    `got ${me.status}`,
  );

  const refresh = await call('POST', '/v1/auth/refresh', { headers: { cookie: cookie ?? '' } });
  check(
    'POST /v1/auth/refresh with the cookie',
    refresh.status === 200 && typeof refresh.json.accessToken === 'string',
    `got ${refresh.status}`,
  );
  const rotated = refresh.headers.get('set-cookie')?.split(';')[0];

  const logout = await call('POST', '/v1/auth/logout', { headers: { cookie: rotated ?? '' } });
  check('POST /v1/auth/logout', logout.status === 204, `got ${logout.status}`);
}

main()
  .catch((err: unknown) => {
    failures += 1;
    process.stdout.write(`✘ ${err instanceof Error ? err.message : String(err)}\n`);
  })
  .finally(() => {
    process.stdout.write(
      failures === 0 ? '\nAll gateway checks passed.\n' : `\n${failures} check(s) failed.\n`,
    );
    process.exitCode = failures === 0 ? 0 : 1;
  });
