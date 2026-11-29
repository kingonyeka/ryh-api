import { randomBytes } from 'node:crypto';
import { generateSigningKey } from '@ryh/auth';

/**
 * Prints a new ES256 signing key as two env lines. Paste them into your .env (local) or the
 * hosting provider's secrets (staging/production). Never commit the output.
 */
const { privateKeyPem } = generateSigningKey();
const kid = `identity-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;

process.stdout.write(
  [
    `JWT_SIGNING_KEY_ID=${kid}`,
    `JWT_SIGNING_KEY_BASE64=${Buffer.from(privateKeyPem).toString('base64')}`,
    '',
  ].join('\n'),
);
