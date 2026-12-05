import { join } from 'node:path';

/** The generated SQL lives in apps/coaching/drizzle, one level above both src/ and dist/. */
export const MIGRATIONS_FOLDER = join(__dirname, '..', 'drizzle');
