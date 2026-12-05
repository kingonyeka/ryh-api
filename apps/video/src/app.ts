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
import { adminVideosRouter } from './modules/admin/admin.routes';
import { AdminVideoService } from './modules/admin/admin.service';
import { catalogRouter } from './modules/catalog/catalog.routes';
import { CatalogService } from './modules/catalog/catalog.service';
import { EntitlementService } from './modules/entitlements/entitlement.service';
import { ReplayImportService } from './modules/replays/replay.service';
import { VideoJobs } from './modules/jobs/jobs';
import { FakeProvider, type VideoProvider } from './modules/vimeo/vimeo';
import { watchRouter } from './modules/watch/watch.routes';
import { WatchService } from './modules/watch/watch.service';

export interface AppSettings {
  corsOrigins: readonly string[];
  /** Kong adds the CORS headers, so this service must not (default false: it adds them). */
  corsViaGateway?: boolean;
  /** When set, only requests carrying Kong's X-Gateway-Secret are served (health excepted). */
  gatewaySecret?: string | undefined;
  /** How often to ask Vimeo about videos still processing (default 60 s). */
  jobsIntervalMs?: number | undefined;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<VideoSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  settings: AppSettings;
  /** Vimeo, or the fake (default) for local and tests. */
  provider?: VideoProvider | undefined;
}

/** Everything the routes, the event consumer and the jobs share. */
export function createServices({
  logger,
  database,
  settings,
  provider = new FakeProvider('http://localhost:8000'),
}: Omit<AppDependencies, 'verifier'>) {
  const { db } = database;
  const catalog = new CatalogService(db);
  const watch = new WatchService(db);
  const entitlements = new EntitlementService(db, logger);
  const admin = new AdminVideoService(db, provider, logger);
  const replays = new ReplayImportService(db, provider, logger);
  const jobs = new VideoJobs(admin, logger, settings.jobsIntervalMs ?? 60_000);
  return { catalog, watch, entitlements, replays, admin, jobs, provider };
}

export type Services = ReturnType<typeof createServices>;

/** Builds the video HTTP app. Kept separate from main.ts so tests can create it directly. */
export function createApp(
  deps: AppDependencies,
  services: Services = createServices(deps),
): Express {
  const { logger, database, verifier, settings } = deps;

  const app = createBaseApp({ logger });
  if (!settings.corsViaGateway) app.use(cors({ allowedOrigins: settings.corsOrigins }));
  if (settings.gatewaySecret) {
    app.use(requireGatewaySecret({ secret: settings.gatewaySecret, exemptPaths: ['/health'] }));
  }

  app.use(healthRouter({ database: () => database.ping() }));
  // Fixed paths (/library, /continue-watching, /:id/playback) before the catalog's /:slug.
  app.use(
    watchRouter(services.watch, verifier, { fakeProvider: services.provider.name === 'fake' }),
  );
  app.use(catalogRouter(services.catalog, verifier));
  app.use(adminVideosRouter(services.admin, services.entitlements, verifier));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
