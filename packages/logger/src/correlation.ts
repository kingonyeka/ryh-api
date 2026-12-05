import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const CORRELATION_HEADER = 'x-request-id';

const VALID_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Reuse the gateway's request ID when it is well formed, otherwise mint one.
 * Untrusted IDs are rejected so a client cannot inject log-forging values.
 */
export function resolveCorrelationId(req: IncomingMessage): string {
  const header = req.headers[CORRELATION_HEADER];
  const candidate = Array.isArray(header) ? header[0] : header;
  return candidate && VALID_ID.test(candidate) ? candidate : randomUUID();
}
