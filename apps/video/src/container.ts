import { createTokenVerifier, remoteJwks, type TokenVerifier } from '@ryh/auth';
import { createDatabase, withDatabaseName, type Database } from '@ryh/db';
import { createLogger, type Logger } from '@ryh/logger';
import type { AppSettings } from './app';
import type { VideoConfig } from './config';
import { schema, type VideoSchema } from './db/schema';
import { FakeProvider, VimeoProvider, type VideoProvider } from './modules/vimeo/vimeo';

export interface Container {
  config: VideoConfig;
  logger: Logger;
  database: Database<VideoSchema>;
  verifier: TokenVerifier;
  settings: AppSettings;
  provider: VideoProvider;
}

/** VIDEO_DATABASE_URL, pointed at VIDEO_DATABASE_NAME when that is set. */
export const videoDatabaseUrl = (config: VideoConfig) =>
  config.VIDEO_DATABASE_NAME
    ? withDatabaseName(config.VIDEO_DATABASE_URL, config.VIDEO_DATABASE_NAME)
    : config.VIDEO_DATABASE_URL;

/** Creates every long-lived object once, at startup, and wires them together. */
export function createContainer(config: VideoConfig): Container {
  const logger = createLogger({ service: 'video', level: config.LOG_LEVEL });

  const database = createDatabase({
    url: videoDatabaseUrl(config),
    ssl: config.VIDEO_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'video',
  });

  // Tokens are checked locally with identity's public keys (fetched once, then cached).
  const verifier = createTokenVerifier({
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    keys: remoteJwks({ url: config.IDENTITY_JWKS_URL }),
  });

  const settings: AppSettings = {
    corsOrigins: config.CORS_ORIGINS,
    corsViaGateway: config.CORS_VIA_GATEWAY,
    gatewaySecret: config.GATEWAY_SECRET,
    jobsIntervalMs: config.JOBS_INTERVAL_MS,
  };

  const provider: VideoProvider =
    config.VIDEO_PROVIDER === 'vimeo'
      ? new VimeoProvider(config.VIMEO_ACCESS_TOKEN!, config.VIMEO_EMBED_DOMAINS)
      : new FakeProvider(config.PUBLIC_API_URL);

  return { config, logger, database, verifier, settings, provider };
}
