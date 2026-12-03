/** Postgres error codes we handle on purpose. Full list: postgresql.org/docs/current/errcodes-appendix.html */
export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';
export const PG_EXCLUSION_VIOLATION = '23P01';

interface PgError {
  code: string;
  constraint?: string;
}

/** Drizzle wraps driver errors, so the Postgres error may be the error itself or its cause. */
function findPgError(err: unknown): PgError | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === 'object' && 'code' in current && typeof current.code === 'string') {
      return current as PgError;
    }
    current = typeof current === 'object' && 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}

function matches(err: unknown, code: string, constraint?: string): boolean {
  const pgError = findPgError(err);
  if (!pgError || pgError.code !== code) return false;
  return constraint === undefined || pgError.constraint === constraint;
}

/**
 * True when an insert/update broke a unique constraint, e.g. two sign-ups with one email at the
 * same moment. Pass the constraint name to be precise: isUniqueViolation(err, 'users_email_key').
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  return matches(err, PG_UNIQUE_VIOLATION, constraint);
}

export function isForeignKeyViolation(err: unknown, constraint?: string): boolean {
  return matches(err, PG_FOREIGN_KEY_VIOLATION, constraint);
}

/** True when a row broke an exclusion constraint, e.g. two bookings for the same time. */
export function isExclusionViolation(err: unknown, constraint?: string): boolean {
  return matches(err, PG_EXCLUSION_VIOLATION, constraint);
}
