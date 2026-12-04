import type { RequestHandler } from 'express';

export interface CorsOptions {
  /** Exact origins allowed to call the API from a browser, e.g. https://app.example.com */
  allowedOrigins: readonly string[];
  /** Allow cookies (needed for the refresh-token cookie). */
  credentials?: boolean;
  /** How long browsers may cache the preflight answer. */
  maxAgeSeconds?: number;
}

const ALLOWED_METHODS = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
const ALLOWED_HEADERS =
  'Authorization,Content-Type,X-Request-Id,Idempotency-Key,X-Assessment-Token,X-Booking-Token,X-Order-Token';

/**
 * Lets the listed browser origins call the API. Any other origin gets no CORS headers, so the
 * browser blocks it. Origins are matched exactly; wildcards are never used with credentials.
 */
export function cors({
  allowedOrigins,
  credentials = true,
  maxAgeSeconds = 600,
}: CorsOptions): RequestHandler {
  const allowed = new Set(allowedOrigins);

  return (req, res, next) => {
    const origin = req.header('origin');
    res.vary('Origin');

    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      if (credentials) res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id,X-Trace-Id,Retry-After');
    }

    if (req.method === 'OPTIONS') {
      if (origin && allowed.has(origin)) {
        res.setHeader('Access-Control-Allow-Methods', ALLOWED_METHODS);
        res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS);
        res.setHeader('Access-Control-Max-Age', String(maxAgeSeconds));
      }
      res.status(204).end();
      return;
    }

    next();
  };
}
