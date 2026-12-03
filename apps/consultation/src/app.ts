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
import type { ConsultationSchema } from './db/schema';
import { assessmentRouter } from './modules/assessment/assessment.routes';
import { AssessmentService } from './modules/assessment/assessment.service';
import { ConsultationJobs } from './modules/jobs/jobs';

export interface AppSettings {
  corsOrigins: readonly string[];
  corsViaGateway?: boolean;
  gatewaySecret?: string | undefined;
  profileEmailsPerHour: number;
  guestAssessmentDays: number;
  jobsIntervalMs: number;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<ConsultationSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  settings: AppSettings;
}

/** Every consultation object, wired once (used by the HTTP app, the jobs and the tests). */
export function createServices({ logger, database, settings }: Omit<AppDependencies, 'verifier'>) {
  const assessments = new AssessmentService(database.db, {
    profileEmailsPerHour: settings.profileEmailsPerHour,
    guestAssessmentDays: settings.guestAssessmentDays,
  });
  const jobs = new ConsultationJobs(assessments, logger, settings.jobsIntervalMs);
  return { assessments, jobs };
}

/** Builds the consultation HTTP app. Kept apart from main.ts so tests can create it directly. */
export function createApp(deps: AppDependencies, services = createServices(deps)): Express {
  const { logger, database, verifier, settings } = deps;
  const app = createBaseApp({ logger });
  if (!settings.corsViaGateway) app.use(cors({ allowedOrigins: settings.corsOrigins }));
  if (settings.gatewaySecret) {
    app.use(requireGatewaySecret({ secret: settings.gatewaySecret, exemptPaths: ['/health'] }));
  }

  app.use(healthRouter({ database: () => database.ping() }));
  app.use(assessmentRouter(verifier, services.assessments));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
