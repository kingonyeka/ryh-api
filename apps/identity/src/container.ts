import {
  createTokenSigner,
  createTokenVerifier,
  staticKeys,
  type TokenSigner,
  type TokenVerifier,
} from '@ryh/auth';
import { createDatabase, type Database } from '@ryh/db';
import { createLogger, type Logger } from '@ryh/logger';
import type { AppSettings } from './app';
import type { IdentityConfig } from './config';
import { schema, type IdentitySchema } from './db/schema';
import { createStorage } from './storage/create-storage';
import type { FileStorage } from './storage/file-storage';

export interface Container {
  config: IdentityConfig;
  logger: Logger;
  database: Database<IdentitySchema>;
  signer: TokenSigner;
  verifier: TokenVerifier;
  storage: FileStorage;
  settings: AppSettings;
}

/** Creates every long-lived object once, at startup, and wires them together. */
export function createContainer(config: IdentityConfig): Container {
  const logger = createLogger({ service: 'identity', level: config.LOG_LEVEL });

  const database = createDatabase({
    url: config.IDENTITY_DATABASE_URL,
    ssl: config.IDENTITY_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'identity',
  });

  const signer = createTokenSigner({
    privateKeyPem: config.JWT_SIGNING_KEY_BASE64,
    kid: config.JWT_SIGNING_KEY_ID,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
  });

  // Identity verifies its own tokens with its own public key; no network call needed.
  const verifier = createTokenVerifier({
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    keys: staticKeys(signer.jwks()),
  });

  const settings: AppSettings = {
    tokenHashSecret: config.TOKEN_HASH_SECRET,
    appUrl: config.APP_URL,
    adminAppUrl: config.ADMIN_APP_URL,
    corsOrigins: config.CORS_ORIGINS,
    corsViaGateway: config.CORS_VIA_GATEWAY,
    gatewaySecret: config.GATEWAY_SECRET,
    cookies: { secure: config.REFRESH_COOKIE_SECURE, sameSite: config.REFRESH_COOKIE_SAMESITE },
    exposeSecretsInLogs: config.DEV_LOG_AUTH_SECRETS,
    oauthClientIds: { google: config.GOOGLE_CLIENT_IDS, apple: config.APPLE_CLIENT_IDS },
  };

  const storage = createStorage(config);

  return { config, logger, database, signer, verifier, storage, settings };
}
