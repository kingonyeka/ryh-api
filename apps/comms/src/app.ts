import type { Express } from 'express';
import type { TokenVerifier } from '@ryh/auth';
import type { Database } from '@ryh/db';
import {
  cors,
  createBaseApp,
  errorHandler,
  healthRouter,
  notFoundHandler,
  requireGatewaySecret,
} from '@ryh/http';
import type { Logger } from '@ryh/logger';
import type { CommsSchema } from './db/schema';
import { inboxRouter } from './modules/inbox/inbox.routes';

export interface AppSettings {
  corsOrigins: readonly string[];
  corsViaGateway?: boolean;
  gatewaySecret?: string | undefined;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<CommsSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  settings: AppSettings;
}

/** comms' HTTP side is small: the in-app inbox. The real work happens on events (main.ts). */
export function createApp({ logger, database, verifier, settings }: AppDependencies): Express {
  const app = createBaseApp({ logger });
  if (!settings.corsViaGateway) app.use(cors({ allowedOrigins: settings.corsOrigins }));
  if (settings.gatewaySecret) {
    app.use(requireGatewaySecret({ secret: settings.gatewaySecret, exemptPaths: ['/health'] }));
  }

  app.use(healthRouter({ database: () => database.ping() }));
  app.use(inboxRouter(database.db, verifier));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
