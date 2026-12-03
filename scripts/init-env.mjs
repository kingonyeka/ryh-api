// Creates or updates your .env from .env.example, so a fresh clone (or a pull that added new
// settings) works with one command:  pnpm env:init
//
//   - No .env yet: copies .env.example.
//   - Adds any setting that is in .env.example but missing from your .env (e.g. after a pull).
//   - Fills in empty secrets: identity's signing key and TOKEN_HASH_SECRET.
//   - Adds the admin app to CORS_ORIGINS if it's missing.
//   - Otherwise never changes a value you already set.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const examplePath = join(root, '.env.example');
const envPath = join(root, '.env');

const keyOf = (line) => /^([A-Z0-9_]+)=/.exec(line)?.[1];
const example = readFileSync(examplePath, 'utf8');
const created = !existsSync(envPath);
let env = created ? example : readFileSync(envPath, 'utf8');
const eol = env.includes('\r\n') ? '\r\n' : '\n';
const lines = env.split(/\r?\n/);
const have = new Set(lines.map(keyOf).filter(Boolean));

// 1. Settings added to .env.example since your .env was made (with their comments).
const added = [];
let pendingComments = [];
for (const line of example.split(/\r?\n/)) {
  if (line.startsWith('#')) pendingComments.push(line);
  else if (keyOf(line) && !have.has(keyOf(line))) {
    added.push(...pendingComments, line);
    have.add(keyOf(line));
    pendingComments = [];
  } else pendingComments = [];
}
if (added.length > 0) {
  while (lines.length && lines.at(-1) === '') lines.pop();
  lines.push('', '# Added by pnpm env:init (new in .env.example)', ...added, '');
}

// 2. Empty secrets get a value.
const filled = [];
const valueOf = (key) => {
  const line = lines.find((l) => keyOf(l) === key);
  return (
    line
      ?.slice(key.length + 1)
      .trim()
      .replace(/^"|"$/g, '') ?? ''
  );
};
const set = (key, value) => {
  const i = lines.findIndex((l) => keyOf(l) === key);
  lines[i] = `${key}=${value}`;
  filled.push(key);
};
if (!valueOf('JWT_SIGNING_KEY_ID') || !valueOf('JWT_SIGNING_KEY_BASE64')) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const kid = `identity-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
  set('JWT_SIGNING_KEY_ID', kid);
  set('JWT_SIGNING_KEY_BASE64', Buffer.from(pem).toString('base64'));
}
if (!valueOf('TOKEN_HASH_SECRET')) set('TOKEN_HASH_SECRET', randomBytes(32).toString('base64url'));

// 3. The admin app must be allowed to call the API.
const admin = valueOf('ADMIN_APP_URL');
const origins = valueOf('CORS_ORIGINS')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
if (admin && have.has('CORS_ORIGINS') && !origins.includes(new URL(admin).origin)) {
  set('CORS_ORIGINS', [...origins, new URL(admin).origin].join(','));
}

writeFileSync(envPath, lines.join(eol));

// 4. Report.
const say = (text) => process.stdout.write(`${text}\n`);
say(created ? '✔ Created .env from .env.example' : '✔ .env checked');
if (added.length) say(`✔ Added new settings: ${added.map(keyOf).filter(Boolean).join(', ')}`);
if (filled.length) say(`✔ Filled in: ${filled.join(', ')}`);
if (!added.length && !filled.length && !created) say('  Nothing to change.');
