import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createDatabase, runMigrations } from '@ryh/db';
import type { Logger } from '@ryh/logger';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, createServices, type AppSettings } from '../app';
import { FakeProvider } from '../modules/vimeo/vimeo';
import { schema, videos, type Video } from '../db/schema';

export const TEST_DATABASE_URL =
  process.env.VIDEO_TEST_DATABASE_URL ?? 'postgres://video_svc:video_dev@localhost:5432/video';

export const testSettings: AppSettings = { corsOrigins: ['http://localhost:3000'] };

/** A real video app on the local Postgres. Tokens come from a throwaway test key. */
export function createTestContext(
  overrides: { settings?: Partial<AppSettings>; logger?: Logger } = {},
) {
  const logger = overrides.logger ?? silentLogger();
  const auth = createTestAuth();
  const database = createDatabase({
    url: TEST_DATABASE_URL,
    schema,
    logger,
    applicationName: 'video-test',
  });
  const provider = new FakeProvider('http://localhost:8000');
  const deps = {
    logger,
    database,
    verifier: auth.verifier,
    settings: { ...testSettings, ...overrides.settings },
    provider,
  };
  const services = createServices(deps);
  const app = createApp(deps, services);
  /** An access token for a member, as identity would issue it. */
  const tokenFor = (userId: string) =>
    auth.signer.sign({ id: userId, type: 'client', permissions: [] }).token;
  /** A staff token with these permissions. */
  const staffToken = (permissions: string[], id = randomUUID()) =>
    auth.signer.sign({ id, type: 'staff', permissions }).token;
  return { app, auth, database, db: database.db, logger, tokenFor, staffToken, services, provider };
}

export const migrate = (database: Parameters<typeof runMigrations>[0]) =>
  runMigrations(database, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });

let counter = 0;
/** Inserts a video with a unique slug. */
export async function createVideo(
  db: ReturnType<typeof createTestContext>['db'],
  values: Partial<typeof videos.$inferInsert> = {},
): Promise<Video> {
  counter += 1;
  const [video] = await db
    .insert(videos)
    .values({
      slug: `video-${Date.now()}-${counter}`,
      title: 'Metabolic Masterclass',
      tier: 'free',
      status: 'published',
      publishedAt: new Date(),
      ...values,
    })
    .returning();
  return video!;
}
