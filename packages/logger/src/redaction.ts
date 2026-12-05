/**
 * Paths pino replaces with "[REDACTED]" before a log line leaves the process.
 *
 * Rule (architecture doc, section 10): health data, credentials and contact details
 * never appear in logs. When you add a field that carries any of these, add it here
 * and add a test in redaction.spec.ts.
 */
export const REDACT_PATHS: readonly string[] = [
  // credentials and tokens
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.verificationCode',
  '*.otp',
  '*.secret',
  // contact details
  '*.email',
  '*.phone',
  '*.mobile',
  // health data
  '*.answers',
  '*.weightKg',
  '*.heightCm',
  '*.bmi',
  '*.bloodPressure',
  '*.medications',
  '*.symptoms',
  '*.transcript',
  '*.notes',
  '*.reportBody',
  // request and response bodies are never logged in full
  'req.body',
  'res.body',
];

export const REDACTED = '[REDACTED]';
