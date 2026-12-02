import { createTokenVerifier, remoteJwks, type TokenVerifier } from '@ryh/auth';
import { createDatabase, withDatabaseName, type Database } from '@ryh/db';
import { createLogger, type Logger } from '@ryh/logger';
import type { AppSettings } from './app';
import { buildCatalog } from './catalog';
import { createChannels, type ChannelSenders } from './channels/create-channels';
import type { CommsConfig } from './config';
import { schema, type CommsSchema } from './db/schema';
import { Dispatcher } from './modules/dispatch/dispatcher';
import { IntakeService } from './modules/intake/intake.service';

export interface Container {
  config: CommsConfig;
  logger: Logger;
  database: Database<CommsSchema>;
  verifier: TokenVerifier;
  channels: ChannelSenders;
  intake: IntakeService;
  dispatcher: Dispatcher;
  settings: AppSettings;
}

/** COMMS_DATABASE_URL, pointed at COMMS_DATABASE_NAME when that is set. */
export const commsDatabaseUrl = (config: CommsConfig) =>
  config.COMMS_DATABASE_NAME
    ? withDatabaseName(config.COMMS_DATABASE_URL, config.COMMS_DATABASE_NAME)
    : config.COMMS_DATABASE_URL;

/** Creates every long-lived object once, at startup. RabbitMQ is connected in main.ts. */
export function createContainer(config: CommsConfig): Container {
  const logger = createLogger({ service: 'comms', level: config.LOG_LEVEL });
  const database = createDatabase({
    url: commsDatabaseUrl(config),
    ssl: config.COMMS_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'comms',
  });
  const verifier = createTokenVerifier({
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    keys: remoteJwks({ url: config.IDENTITY_JWKS_URL }),
  });
  const channels = createChannels(config, logger);
  const intake = new IntakeService(database.db, buildCatalog(), { appUrl: config.APP_URL }, logger);
  const dispatcher = new Dispatcher(database.db, channels, logger, {
    intervalMs: config.DISPATCH_INTERVAL_MS,
  });
  const settings: AppSettings = {
    corsOrigins: config.CORS_ORIGINS,
    corsViaGateway: config.CORS_VIA_GATEWAY,
    gatewaySecret: config.GATEWAY_SECRET,
  };
  return { config, logger, database, verifier, channels, intake, dispatcher, settings };
}
