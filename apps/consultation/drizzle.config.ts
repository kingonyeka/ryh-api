import { defineConfig } from 'drizzle-kit';

/** Used by `pnpm --filter @ryh/consultation db:generate` to turn schema changes into SQL migrations. */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
