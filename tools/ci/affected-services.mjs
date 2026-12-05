#!/usr/bin/env node
/**
 * Prints a JSON array of services affected by the changes between BASE and HEAD,
 * for GitHub Actions matrices:   node tools/ci/affected-services.mjs origin/main HEAD
 *
 * A change to shared code (packages/, the lockfile, root config, the Dockerfile) affects
 * every service; a change under apps/<name>-service affects that service only.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [base = 'origin/main', head = 'HEAD'] = process.argv.slice(2);
const { services } = JSON.parse(readFileSync('tools/generators/service/services.json', 'utf8'));
const all = services.map((s) => ({ name: s.name, port: s.port }));

let changed;
try {
  changed = execFileSync('git', ['diff', '--name-only', `${base}...${head}`], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
} catch {
  changed = null; // no merge base (first push): build everything
}

const SHARED = [
  /^packages\//,
  /^pnpm-lock\.yaml$/,
  /^package\.json$/,
  /^tsconfig\.base\.json$/,
  /^infra\/docker\/service\.Dockerfile$/,
];
const result =
  !changed || changed.some((f) => SHARED.some((re) => re.test(f)))
    ? all
    : all.filter((s) => changed.some((f) => f.startsWith(`apps/${s.name}-service/`)));

process.stdout.write(JSON.stringify(result));
