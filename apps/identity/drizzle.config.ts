import { defineConfig } from 'drizzle-kit';

/** Used by `pnpm db:generate` to turn changes in src/db/schema.ts into SQL migrations. */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
