import { randomUUID } from 'node:crypto';

/**
 * Small client for flow tests run against a deployed stack (local compose, dev or staging)
 * through the gateway. Every write gets a fresh Idempotency-Key unless the test passes one,
 * so retries can be tested on purpose.
 */
export const GATEWAY_URL = process.env.E2E_GATEWAY_URL ?? 'http://localhost:8000';

export interface ApiResponse<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
}

export async function api<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: { body?: unknown; token?: string; idempotencyKey?: string; cookie?: string } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-request-id': `e2e-${randomUUID()}`,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET' && method !== 'DELETE')
    headers['idempotency-key'] = options.idempotencyKey ?? randomUUID();

  const res = await fetch(`${GATEWAY_URL}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : undefined) as T };
}

/** Poll until `check` returns a value (eventual consistency across services). */
export async function eventually<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 15_000,
  everyMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}
