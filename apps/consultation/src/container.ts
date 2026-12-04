import { createTokenVerifier, remoteJwks, type TokenVerifier } from '@ryh/auth';
import { createDatabase, withDatabaseName, type Database } from '@ryh/db';
import { createLogger, type Logger } from '@ryh/logger';
import type { AppSettings } from './app';
import type { ConsultationConfig } from './config';
import { schema, type ConsultationSchema } from './db/schema';
import { DailyRooms, FakeRooms, type VideoRooms } from './modules/visits/video';
import {
  AnthropicNoteWriter,
  FakeNoteWriter,
  type NoteWriter,
} from './modules/reports/note-writer';

export interface Container {
  config: ConsultationConfig;
  logger: Logger;
  database: Database<ConsultationSchema>;
  verifier: TokenVerifier;
  settings: AppSettings;
  video: VideoRooms;
  writer: NoteWriter;
}

/** CONSULTATION_DATABASE_URL, pointed at CONSULTATION_DATABASE_NAME when that is set. */
export const consultationDatabaseUrl = (config: ConsultationConfig) =>
  config.CONSULTATION_DATABASE_NAME
    ? withDatabaseName(config.CONSULTATION_DATABASE_URL, config.CONSULTATION_DATABASE_NAME)
    : config.CONSULTATION_DATABASE_URL;

/** Creates every long-lived object once, at startup. RabbitMQ is connected in main.ts. */
export function createContainer(config: ConsultationConfig): Container {
  const logger = createLogger({ service: 'consultation', level: config.LOG_LEVEL });
  const database = createDatabase({
    url: consultationDatabaseUrl(config),
    ssl: config.CONSULTATION_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'consultation',
  });
  const verifier = createTokenVerifier({
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    keys: remoteJwks({ url: config.IDENTITY_JWKS_URL }),
  });
  const settings: AppSettings = {
    corsOrigins: config.CORS_ORIGINS,
    corsViaGateway: config.CORS_VIA_GATEWAY,
    gatewaySecret: config.GATEWAY_SECRET,
    profileEmailsPerHour: config.PROFILE_EMAILS_PER_HOUR,
    guestAssessmentDays: config.GUEST_ASSESSMENT_DAYS,
    jobsIntervalMs: config.JOBS_INTERVAL_MS,
    holdMinutes: config.BOOKING_HOLD_MINUTES,
    slotStepMinutes: config.BOOKING_SLOT_STEP_MINUTES,
    minNoticeMinutes: config.BOOKING_MIN_NOTICE_MINUTES,
    maxDaysAhead: config.BOOKING_MAX_DAYS_AHEAD,
    visitPolicy: {
      changeCutoffHours: config.VISIT_CHANGE_CUTOFF_HOURS,
      maxReschedules: config.VISIT_MAX_RESCHEDULES,
      checkInMinutes: config.VISIT_CHECK_IN_MINUTES,
    },
    publicApiUrl: config.PUBLIC_API_URL,
    transcriptRetentionDays: config.TRANSCRIPT_RETENTION_DAYS,
    dailyWebhookSecret: config.DAILY_WEBHOOK_SECRET,
  };
  const video: VideoRooms =
    config.VIDEO_PROVIDER === 'daily'
      ? new DailyRooms(config.DAILY_API_KEY!)
      : new FakeRooms(config.PUBLIC_API_URL);
  const writer: NoteWriter =
    config.AI_PROVIDER === 'anthropic'
      ? new AnthropicNoteWriter(config.ANTHROPIC_API_KEY!, config.AI_MODEL)
      : new FakeNoteWriter();
  return { config, logger, database, verifier, settings, video, writer };
}
