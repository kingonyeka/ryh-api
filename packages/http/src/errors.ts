/** One field-level problem, e.g. { field: 'email', message: 'Invalid email address' }. */
export interface FieldError {
  field: string;
  message: string;
}

/**
 * The only error type our code throws on purpose. The error handler turns it into an
 * RFC 9457 problem-details response. `code` is stable, so the frontend can switch on it.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly errors?: FieldError[],
    /**
     * Extra fields for the frontend, added to the response body (RFC 9457 extension members),
     * e.g. { attemptsRemaining: 2 } or { retryAfterSeconds: 30 }.
     */
    public readonly extensions?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, errors?: FieldError[], code = 'bad_request') =>
  new AppError(400, code, message, errors);

export const unauthorized = (message = 'Authentication required', code = 'unauthorized') =>
  new AppError(401, code, message);

export const forbidden = (message = 'You do not have permission to do this', code = 'forbidden') =>
  new AppError(403, code, message);

export const notFound = (message = 'Resource not found', code = 'not_found') =>
  new AppError(404, code, message);

export const conflict = (message: string, code = 'conflict') => new AppError(409, code, message);

export const tooManyRequests = (
  message = 'Too many requests, try again later',
  code = 'rate_limited',
  extensions?: Record<string, unknown>,
) => new AppError(429, code, message, undefined, extensions);
