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
import type { VideoSchema } from './db/schema';
import { catalogRouter } from './modules/catalog/catalog.routes';
import { CatalogService } from './modules/catalog/catalog.service';

export interface AppSettings {
  corsOrigins: readonly string[];
  /** Kong adds the CORS headers, so this service must not (default false: it adds them). */
  corsViaGateway?: boolean;
  /** When set, only requests carrying Kong's X-Gateway-Secret are served (health excepted). */
  gatewaySecret?: string | undefined;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<VideoSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  settings: AppSettings;
}

/** Builds the video HTTP app. Kept separate from main.ts so tests can create it directly. */
export function createApp({ logger, database, verifier, settings }: AppDependencies): Express {
  const { db } = database;
  const catalog = new CatalogService(db);

  const app = createBaseApp({ logger });
  if (!settings.corsViaGateway) app.use(cors({ allowedOrigins: settings.corsOrigins }));
  if (settings.gatewaySecret) {
    app.use(requireGatewaySecret({ secret: settings.gatewaySecret, exemptPaths: ['/health'] }));
  }

  app.use(healthRouter({ database: () => database.ping() }));
  app.use(catalogRouter(catalog, verifier));
  // Next: playbackRouter, progressRouter, adminVideosRouter (see apps/video/README.md).

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
