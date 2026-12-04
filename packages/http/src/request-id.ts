import { randomUUID } from 'node:crypto';
import { trace } from '@opentelemetry/api';
import type { RequestHandler } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';
/** The trace this request belongs to (when tracing is on): search for it in Grafana. */
export const TRACE_ID_HEADER = 'x-trace-id';

/** The current trace's ID, or undefined when tracing is off. */
export function currentTraceId(): string | undefined {
  const context = trace.getActiveSpan()?.spanContext();
  return context && trace.isSpanContextValid(context) ? context.traceId : undefined;
}
const SAFE_ID = /^[A-Za-z0-9._-]{8,128}$/;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requestId(); the same ID Kong added at the edge, or a new one. */
      id: string;
    }
  }
}

/**
 * Reuses the request ID set by Kong (so one ID follows a request across services) or makes a
 * new one. Rejects odd values so callers can't inject text into our logs. With tracing on, the
 * trace ID is returned too (X-Trace-Id), so a support ticket can point at the exact trace.
 */
export function requestId(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header(REQUEST_ID_HEADER);
    req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader(REQUEST_ID_HEADER, req.id);
    const traceId = currentTraceId();
    if (traceId) res.setHeader(TRACE_ID_HEADER, traceId);
    next();
  };
}
