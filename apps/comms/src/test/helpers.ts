import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createDatabase, runMigrations } from '@ryh/db';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, type AppSettings } from '../app';
import { buildCatalog } from '../catalog';
import type { NotificationDefinition } from '../catalog/types';
import type { EmailMessage, SendResult, SmsMessage } from '../channels/channels';
import { schema } from '../db/schema';
import { Dispatcher } from '../modules/dispatch/dispatcher';
import { IntakeService } from '../modules/intake/intake.service';

export const TEST_DATABASE_URL =
  process.env.COMMS_TEST_DATABASE_URL ?? 'postgres://comms_svc:comms_dev@localhost:5432/comms';

export const APP_URL = 'http://localhost:3000';

/** Email and SMS senders that remember what they were asked to send. */
export function fakeSenders() {
  const emails: EmailMessage[] = [];
  const texts: SmsMessage[] = [];
  let failNext: Error | undefined;
  const take = (): SendResult => {
    if (failNext) {
      const err = failNext;
      failNext = undefined;
      throw err;
    }
    return { providerMessageId: `msg-${randomUUID()}` };
  };
  return {
    emails,
    texts,
    failWith: (err: Error) => (failNext = err),
    senders: {
      email: {
        driver: 'fake',
        send: (m: EmailMessage) => Promise.resolve().then(() => (emails.push(m), take())),
      },
      sms: {
        driver: 'fake',
        send: (m: SmsMessage) => Promise.resolve().then(() => (texts.push(m), take())),
      },
    },
  };
}

/** The comms service on the local Postgres, with fake providers and an optional custom catalog. */
export function createTestContext(
  options: {
    settings?: Partial<AppSettings>;
    logger?: Logger;
    definitions?: NotificationDefinition[];
  } = {},
) {
  const logger = options.logger ?? silentLogger();
  const auth = createTestAuth();
  const database = createDatabase({
    url: TEST_DATABASE_URL,
    schema,
    logger,
    applicationName: 'comms-test',
  });
  const app = createApp({
    logger,
    database,
    verifier: auth.verifier,
    settings: { corsOrigins: [APP_URL], ...options.settings },
  });
  const fake = fakeSenders();
  const intake = new IntakeService(
    database.db,
    buildCatalog(options.definitions),
    { appUrl: APP_URL },
    logger,
  );
  const dispatcher = new Dispatcher(database.db, fake.senders, logger);
  const tokenFor = (userId: string) =>
    auth.signer.sign({ id: userId, type: 'client', permissions: [] }).token;
  return { app, auth, database, db: database.db, intake, dispatcher, fake, tokenFor, logger };
}

export const migrate = (database: Parameters<typeof runMigrations>[0]) =>
  runMigrations(database, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });

/** An event as RabbitMQ would deliver it. */
export const eventOf = (type: string, payload: Record<string, unknown>): EventEnvelope => ({
  id: randomUUID(),
  type,
  source: type.split('.')[0]!,
  occurredAt: new Date().toISOString(),
  payload,
});

export const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
