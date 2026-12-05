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
import type { CoachingSchema } from './db/schema';
import { adminRouter } from './modules/admin.routes';
import { AssignmentService } from './modules/assignments/assignment.service';
import { CalendarService } from './modules/calendar/calendar.service';
import { ClassService } from './modules/classes/class.service';
import { FakeClassRooms, type ClassRooms } from './modules/classes/rooms';
import { CohortService } from './modules/cohorts/cohort.service';
import { EnrolmentService } from './modules/enrolments/enrolment.service';
import { CoachingEventHandler } from './modules/events/event-handler';
import { CoachingJobs } from './modules/jobs/jobs';
import { memberRouter } from './modules/member.routes';
import { OverviewService } from './modules/overview/overview.service';
import { ProgramService } from './modules/program/program.service';
import { QuizService } from './modules/quizzes/quiz.service';
import { WaitlistService } from './modules/waitlist/waitlist.service';
import type { Ctx, CoachingSettings } from './shared/context';
import { MemoryFiles, type PrivateFiles } from './storage/private-files';

export interface AppSettings extends CoachingSettings {
  corsOrigins: readonly string[];
  /** Kong adds the CORS headers, so this service must not (default false: it adds them). */
  corsViaGateway?: boolean;
  /** When set, only requests carrying Kong's X-Gateway-Secret are served (health excepted). */
  gatewaySecret?: string | undefined;
  jobsIntervalMs?: number | undefined;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<CoachingSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  settings: AppSettings;
  rooms?: ClassRooms | undefined;
  files?: PrivateFiles | undefined;
  /** Tests move time. */
  now?: () => Date;
}

/** Everything the routes, the event consumer and the jobs share. */
export function createServices({
  logger,
  database,
  settings,
  rooms = new FakeClassRooms(settings.publicApiUrl),
  files = new MemoryFiles(),
  now = () => new Date(),
}: Omit<AppDependencies, 'verifier'>) {
  const ctx: Ctx = { db: database.db, logger, files, rooms, settings, now };
  const enrolments = new EnrolmentService(ctx);
  const cohorts = new CohortService(ctx);
  const classes = new ClassService(ctx, enrolments);
  const program = new ProgramService(ctx);
  const assignments = new AssignmentService(ctx, enrolments);
  const quizzes = new QuizService(ctx, enrolments);
  const overview = new OverviewService(ctx, enrolments, classes, cohorts);
  const calendar = new CalendarService(ctx);
  const waitlist = new WaitlistService(ctx);
  const events = new CoachingEventHandler(ctx, enrolments, classes);
  const jobs = new CoachingJobs(classes, waitlist, logger, settings.jobsIntervalMs ?? 60_000);
  return {
    ctx,
    enrolments,
    cohorts,
    classes,
    program,
    assignments,
    quizzes,
    overview,
    calendar,
    waitlist,
    events,
    jobs,
    rooms,
    files,
  };
}

export type Services = ReturnType<typeof createServices>;

/** Builds the coaching HTTP app. Kept separate from main.ts so tests can create it directly. */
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
  app.use(memberRouter({ ...services, verifier, fakeRooms: services.rooms.name === 'fake' }));
  app.use(adminRouter({ ...services, verifier }));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
