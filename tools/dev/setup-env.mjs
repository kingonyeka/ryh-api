#!/usr/bin/env node
// Creates local env files for development. Never overwrites an existing file.
//   - .env                     copied from .env.example (shared values)
//   - apps/<service>/.env      that service's own DATABASE_URL (database per service,
//                              matching infra/docker/postgres/init.sql)
import { copyFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const created = [];

const rootEnv = join(root, '.env');
if (!existsSync(rootEnv)) {
  copyFileSync(join(root, '.env.example'), rootEnv);
  created.push('.env');
}

for (const app of readdirSync(join(root, 'apps'), { withFileTypes: true })) {
  if (!app.isDirectory() || !app.name.endsWith('-service')) continue;
  const file = join(root, 'apps', app.name, '.env');
  if (existsSync(file)) continue;
  const db = app.name.replace(/-service$/, '').replaceAll('-', '_');
  writeFileSync(
    file,
    '# Local only. Overrides the root .env for this service (database per service).\n' +
      `DATABASE_URL=postgres://${db}:${db}_local_only@localhost:5432/${db}\n`,
  );
  created.push(`apps/${app.name}/.env`);
}

console.log(created.length ? `Created:\n  ${created.join('\n  ')}` : 'All env files already exist.');
