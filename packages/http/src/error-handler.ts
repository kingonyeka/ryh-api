import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from '@ryh/logger';
import { AppError, notFound } from './errors';
import { currentTraceId } from './request-id';

interface BodyParserError {
  type: string;
  status: number;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  return typeof err === 'object' && err !== null && 'type' in err && 'status' in err;
}

/** Maps Express's own body errors (bad JSON, too large) to our error type. */
function normalise(err: unknown): AppError | undefined {
  if (err instanceof AppError) return err;
  if (isBodyParserError(err)) {
    if (err.type === 'entity.parse.failed') {
      return new AppError(400, 'invalid_json', 'Request body is not valid JSON');
    }
    if (err.type === 'entity.too.large') {
      return new AppError(413, 'payload_too_large', 'Request body is too large');
    }
  }
  return undefined;
}

/** 404 for any route no router matched. Register after all routes. */
export function notFoundHandler(): RequestHandler {
  return (req, _res, next) =>
    next(notFound(`No route for ${req.method} ${req.path}`, 'route_not_found'));
}

/**
 * Sends every error as RFC 9457 problem details:
 *   { type, title, status, detail, code, requestId, traceId?, errors? }
 * Unexpected errors are logged with their stack and shown to the caller as a plain 500,
 * so internals never leak.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, _next) => {
    const known = normalise(err);
    const status = known?.status ?? 500;
    const traceId = currentTraceId();

    if (known) {
      logger.warn({ requestId: req.id, code: known.code, status }, known.message);
    } else {
      logger.error({ requestId: req.id, err }, 'Unhandled error');
    }

    const retryAfter = known?.extensions?.retryAfterSeconds;
    if (typeof retryAfter === 'number') res.setHeader('Retry-After', String(Math.ceil(retryAfter)));

    res
      .status(status)
      .type('application/problem+json')
      .json({
        type: 'about:blank',
        title: known ? known.message : 'Internal server error',
        status,
        detail: known ? known.message : 'Something went wrong. Please try again.',
        code: known?.code ?? 'internal_error',
        requestId: req.id,
        ...(traceId ? { traceId } : {}),
        ...(known?.extensions ?? {}),
        ...(known?.errors ? { errors: known.errors } : {}),
      });
  };
}
