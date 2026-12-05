import { createTokenVerifier, remoteJwks, type TokenVerifier } from '@ryh/auth';
import { createDatabase, withDatabaseName, type Database } from '@ryh/db';
import { createLogger, type Logger } from '@ryh/logger';
import type { AppSettings } from './app';
import type { CoachingConfig } from './config';
import { schema, type CoachingSchema } from './db/schema';
import { DailyClassRooms, FakeClassRooms, type ClassRooms } from './modules/classes/rooms';
import { CloudinaryFiles, MemoryFiles, S3Files, type PrivateFiles } from './storage/private-files';

export interface Container {
  config: CoachingConfig;
  logger: Logger;
  database: Database<CoachingSchema>;
  verifier: TokenVerifier;
  settings: AppSettings;
  rooms: ClassRooms;
  files: PrivateFiles;
}

/** COACHING_DATABASE_URL, pointed at COACHING_DATABASE_NAME when that is set. */
export const coachingDatabaseUrl = (config: CoachingConfig) =>
  config.COACHING_DATABASE_NAME
    ? withDatabaseName(config.COACHING_DATABASE_URL, config.COACHING_DATABASE_NAME)
    : config.COACHING_DATABASE_URL;

/** Private files: S3/MinIO, Cloudinary, or memory (tests). The config has checked the settings. */
export function createFiles(config: CoachingConfig): PrivateFiles {
  switch (config.STORAGE_DRIVER) {
    case 's3':
      return S3Files.create({
        bucket: config.S3_BUCKET!,
        region: config.S3_REGION!,
        endpoint: config.S3_ENDPOINT,
        credentials:
          config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
            ? { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY }
            : undefined,
      });
    case 'cloudinary':
      return CloudinaryFiles.create(config.CLOUDINARY_URL!, config.CLOUDINARY_FOLDER);
    case 'memory':
      return new MemoryFiles();
  }
}

/** Creates every long-lived object once, at startup, and wires them together. */
export function createContainer(config: CoachingConfig): Container {
  const logger = createLogger({ service: 'coaching', level: config.LOG_LEVEL });
  const database = createDatabase({
    url: coachingDatabaseUrl(config),
    ssl: config.COACHING_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'coaching',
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
    jobsIntervalMs: config.JOBS_INTERVAL_MS,
    joinMinutesBefore: config.CLASS_JOIN_MINUTES_BEFORE,
    maxParticipants: config.CLASS_MAX_PARTICIPANTS,
    appUrl: config.APP_URL,
    publicApiUrl: config.PUBLIC_API_URL,
  };
  const rooms: ClassRooms =
    config.CLASSES_PROVIDER === 'daily'
      ? new DailyClassRooms(config.DAILY_API_KEY!)
      : new FakeClassRooms(config.PUBLIC_API_URL);
  return { config, logger, database, verifier, settings, rooms, files: createFiles(config) };
}
