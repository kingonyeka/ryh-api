import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';

import { DomainError } from './domain-errors';

/** RFC 9457 problem details. `type` links to the error catalogue in docs/api/errors.md. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  instance?: string;
  correlationId?: string;
  errors?: unknown;
}

interface HttpRequestLike {
  url: string;
  id?: string;
}
interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  type(contentType: string): HttpResponseLike;
  json(body: unknown): void;
}

const TYPE_BASE = 'https://docs.reclaimyourhealth.dev/errors/';

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export function toProblem(exception: unknown, instance?: string, correlationId?: string): ProblemDetails {
  if (exception instanceof DomainError) {
    return {
      type: `${TYPE_BASE}${exception.code}`,
      title: TITLES[exception.status] ?? 'Error',
      status: exception.status,
      code: exception.code,
      detail: exception.message,
      instance,
      correlationId,
      ...(exception.details ? { errors: exception.details } : {}),
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    const body =
      typeof response === 'object' && response !== null ? (response as Record<string, unknown>) : {};
    const message = body.message;
    return {
      type: `${TYPE_BASE}http_${status}`,
      title: TITLES[status] ?? exception.name,
      status,
      code: status === 400 ? 'validation_failed' : `http_${status}`,
      detail: Array.isArray(message) ? 'Request validation failed' : exception.message,
      instance,
      correlationId,
      ...(Array.isArray(message) ? { errors: message } : {}),
    };
  }

  // Unknown errors: never leak internals (stack, SQL, provider payloads) to clients.
  return {
    type: `${TYPE_BASE}internal_error`,
    title: TITLES[500]!,
    status: 500,
    code: 'internal_error',
    detail: 'Something went wrong. Quote the correlation ID if you contact support.',
    instance,
    correlationId,
  };
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<HttpRequestLike>();
    const res = ctx.getResponse<HttpResponseLike>();
    const problem = toProblem(exception, req.url, req.id);

    if (problem.status >= 500) {
      this.logger.error({ err: exception, correlationId: req.id }, 'Unhandled error');
    }

    res.status(problem.status).type('application/problem+json').json(problem);
  }
}
