import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { createDatabase, runMigrations } from '@ryh/db';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, createServices, type AppSettings } from '../app';
import { outboxMessages, schema } from '../db/schema';
import { FakeClassRooms } from '../modules/classes/rooms';
import { MemoryFiles } from '../storage/private-files';

export const TEST_DATABASE_URL =
  process.env.COACHING_TEST_DATABASE_URL ??
  'postgres://coaching_svc:coaching_dev@localhost:5432/coaching';

export const testSettings: AppSettings = {
  corsOrigins: ['http://localhost:3000'],
  joinMinutesBefore: 10,
  maxParticipants: 25,
  appUrl: 'http://localhost:3000',
  publicApiUrl: 'http://localhost:8000',
};

/** A clock the tests can move. */
export class TestClock {
  constructor(public time = new Date()) {}
  now = () => new Date(this.time);
  set(date: Date | string) {
    this.time = new Date(date);
  }
  advance(ms: number) {
    this.time = new Date(this.time.getTime() + ms);
  }
}

/** A real coaching app on the local Postgres, with a movable clock. */
export function createTestContext(
  overrides: { settings?: Partial<AppSettings>; logger?: Logger; clock?: TestClock } = {},
) {
  const logger = overrides.logger ?? silentLogger();
  const auth = createTestAuth();
  const database = createDatabase({
    url: TEST_DATABASE_URL,
    schema,
    logger,
    applicationName: 'coaching-test',
  });
  const clock = overrides.clock ?? new TestClock();
  const rooms = new FakeClassRooms('http://localhost:8000');
  const files = new MemoryFiles();
  const deps = {
    logger,
    database,
    verifier: auth.verifier,
    settings: { ...testSettings, ...overrides.settings },
    rooms,
    files,
    now: clock.now,
  };
  const services = createServices(deps);
  const app = createApp(deps, services);
  const tokenFor = (userId: string) => auth.tokenFor({ id: userId, type: 'client' });
  const staffToken = (permissions: string[], id = randomUUID()) =>
    auth.tokenFor({ id, type: 'staff', permissions });
  return {
    app,
    database,
    db: database.db,
    services,
    rooms,
    files,
    clock,
    tokenFor,
    staffToken,
  };
}

export type TestContext = ReturnType<typeof createTestContext>;

export const migrate = (database: Parameters<typeof runMigrations>[0]) =>
  runMigrations(database, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });

/** An event as RabbitMQ would deliver it. */
export const envelope = (type: string, payload: Record<string, unknown>): EventEnvelope => ({
  id: randomUUID(),
  type,
  source: 'test',
  occurredAt: new Date().toISOString(),
  payload,
});

/** Events this test saved in the outbox, by type. */
export async function outboxOf(ctx: TestContext, type: string) {
  const rows = await ctx.db.select().from(outboxMessages).where(eq(outboxMessages.type, type));
  return rows.map((r) => r.payload as Record<string, unknown>);
}

export const STAFF = ['programs:manage', 'enrolments:read', 'enrolments:manage', 'coaching:teach'];

/** A PDF's first bytes are enough for the type check. */
export const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 32)]);
export const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200)]);

/**
 * A cohort whose week-1 class is `firstClassAt`, open for sign-ups, made through the admin API
 * (each test gets its own cohort, so tests don't share places).
 */
export async function createCohort(
  ctx: TestContext,
  input: {
    firstClassAt: Date;
    startsOn?: string;
    capacity?: number;
    signupsOpenAt?: Date | null;
    status?: 'draft' | 'open';
    welcomeCallAt?: Date;
  },
) {
  const services = ctx.services;
  const startsOn = input.startsOn ?? input.firstClassAt.toISOString().slice(0, 10);
  const cohort = await services.cohorts.create({
    startsOn: new Date(new Date(`${startsOn}T12:00:00Z`).getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10),
    firstClassAt: input.firstClassAt,
    capacity: input.capacity ?? 15,
    signupsOpenAt: input.signupsOpenAt ?? null,
    status: input.status ?? 'open',
    welcomeCallAt: input.welcomeCallAt ?? null,
  });
  return cohort;
}

/** Pays for a place: hold + commerce.order.confirmed (as commerce would send it). */
export async function enrol(
  ctx: TestContext,
  cohortId: string,
  userId = randomUUID(),
  name = 'Tolu Adebayo',
) {
  const hold = await ctx.services.cohorts.hold(cohortId, userId, name);
  await ctx.services.events.handle(
    envelope('commerce.order.confirmed.v1', {
      orderId: randomUUID(),
      userId,
      email: `${userId.slice(0, 8)}@example.com`,
      guest: null,
      paymentPlan: 'full',
      lines: [{ kind: 'program', refId: '12-week-reset', metadata: hold.checkout.metadata }],
    }),
  );
  const me = await ctx.services.overview.me(userId);
  const enrolment = me.enrolments.find((e) => e.cohort.id === cohortId)!;
  return { userId, enrolmentId: enrolment.id, hold };
}

/** Empties everything but the program, so each test starts from a clean slate. */
export async function reset(ctx: TestContext) {
  await ctx.db.execute(
    sql`TRUNCATE cohorts, cohort_sessions, seat_holds, enrolments, attendance, replay_progress, lesson_progress, submissions, quiz_attempts, waitlist, calendar_feeds, processed_events, outbox_messages, assignments, quizzes CASCADE`,
  );
  await ctx.db.execute(
    sql`UPDATE program_weeks SET lessons = '[]'::jsonb, resources = '[]'::jsonb`,
  );
}

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
