/**
 * Errors thrown by application and domain code. They carry a stable machine-readable
 * `code` that clients switch on, and an HTTP status the problem-details filter uses.
 * Messages are safe to show to users: never put health data or secrets in them.
 */
export abstract class DomainError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;

  constructor(
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationFailedError extends DomainError {
  readonly status = 400;
  readonly code = 'validation_failed';
}

export class UnauthenticatedError extends DomainError {
  readonly status = 401;
  readonly code = 'unauthenticated';
}

export class ForbiddenError extends DomainError {
  readonly status = 403;
  readonly code = 'forbidden';
}

export class NotFoundError extends DomainError {
  readonly status = 404;
  readonly code = 'not_found';
}

/** State conflict: slot already taken, version mismatch, request still in progress. */
export class ConflictError extends DomainError {
  readonly status = 409;
  readonly code: string;
  constructor(message: string, code = 'conflict', details?: Record<string, unknown>) {
    super(message, details);
    this.code = code;
  }
}

/** Same Idempotency-Key re-used with a different request body. */
export class IdempotencyKeyReusedError extends DomainError {
  readonly status = 422;
  readonly code = 'idempotency_key_reused';
}

export class RateLimitedError extends DomainError {
  readonly status = 429;
  readonly code = 'rate_limited';
}

/** A provider (Stripe, Twilio, Daily…) failed or timed out. */
export class UpstreamUnavailableError extends DomainError {
  readonly status = 503;
  readonly code = 'upstream_unavailable';
}
