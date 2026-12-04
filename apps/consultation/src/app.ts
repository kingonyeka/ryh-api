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
import { AvailabilityService } from './modules/booking/availability.service';
import { bookingRouter } from './modules/booking/booking.routes';
import { BookingService } from './modules/booking/booking.service';
import { ConsultationEventHandler } from './modules/events/event-handler';
import { ConsultationJobs } from './modules/jobs/jobs';
import type { VisitPolicy } from './modules/booking/booking.service';
import { FakeRooms, type VideoRooms } from './modules/visits/video';
import { visitRouter } from './modules/visits/visit.routes';
import { VisitService } from './modules/visits/visit.service';

export interface AppSettings {
  corsOrigins: readonly string[];
  corsViaGateway?: boolean;
  gatewaySecret?: string | undefined;
  profileEmailsPerHour: number;
  guestAssessmentDays: number;
  jobsIntervalMs: number;
  holdMinutes: number;
  slotStepMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  /** 24-hour rule, reschedule limit, waiting room opening. */
  visitPolicy?: VisitPolicy | undefined;
  /** The gateway's public URL (calendar feed links). */
  publicApiUrl?: string | undefined;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<ConsultationSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  settings: AppSettings;
  /** Daily.co, or the fake (default) for local and tests. */
  video?: VideoRooms | undefined;
}

/** Every consultation object, wired once (used by the HTTP app, the jobs and the tests). */
export function createServices({
  logger,
  database,
  settings,
  video = new FakeRooms(settings.publicApiUrl ?? 'http://localhost:8000'),
}: Omit<AppDependencies, 'verifier'>) {
  const assessments = new AssessmentService(database.db, {
    profileEmailsPerHour: settings.profileEmailsPerHour,
    guestAssessmentDays: settings.guestAssessmentDays,
  });
  const availability = new AvailabilityService(database.db, {
    slotStepMinutes: settings.slotStepMinutes,
    minNoticeMinutes: settings.minNoticeMinutes,
    maxDaysAhead: settings.maxDaysAhead,
  });
  const bookings = new BookingService(database.db, availability, assessments, logger, {
    holdMinutes: settings.holdMinutes,
    policy: settings.visitPolicy,
  });
  const visits = new VisitService(database.db, bookings, availability, video, logger, {
    publicApiUrl: settings.publicApiUrl ?? 'http://localhost:8000',
  });
  const events = new ConsultationEventHandler(database.db, bookings, logger);
  const jobs = new ConsultationJobs(assessments, bookings, logger, settings.jobsIntervalMs, visits);
  return { assessments, availability, bookings, visits, video, events, jobs };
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
  app.use(bookingRouter(verifier, services.availability, services.bookings));
  app.use(visitRouter(verifier, services.visits, { fakeVideo: services.video.name === 'fake' }));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
