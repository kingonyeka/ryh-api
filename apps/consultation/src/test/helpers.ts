import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createDatabase, runMigrations } from '@ryh/db';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, createServices, type AppSettings } from '../app';
import { outboxMessages, schema } from '../db/schema';

export const TEST_DATABASE_URL =
  process.env.CONSULTATION_TEST_DATABASE_URL ??
  'postgres://consultation_svc:consultation_dev@localhost:5432/consultation';

export const testSettings: AppSettings = {
  corsOrigins: ['http://localhost:3000'],
  profileEmailsPerHour: 3,
  guestAssessmentDays: 30,
  jobsIntervalMs: 60_000,
  holdMinutes: 10,
  slotStepMinutes: 30,
  minNoticeMinutes: 120,
  maxDaysAhead: 60,
};

/** Consultation on the local Postgres, with test tokens. */
export function createTestContext(settings: Partial<AppSettings> = {}) {
  const logger = silentLogger();
  const auth = createTestAuth();
  const database = createDatabase({
    url: TEST_DATABASE_URL,
    schema,
    logger,
    applicationName: 'consultation-test',
  });
  const deps = {
    logger,
    database,
    verifier: auth.verifier,
    settings: { ...testSettings, ...settings },
  };
  const services = createServices(deps);
  const app = createApp(deps, services);

  const member = (name = 'Tolu Adebayo') => {
    const id = randomUUID();
    const email = `tolu.${id.slice(0, 8)}@example.com`;
    const token = auth.signer.sign({ id, type: 'client', permissions: [], email, name }).token;
    return { id, email, name, headers: { authorization: `Bearer ${token}` } };
  };
  const staff = (permissions: string[]) => {
    const id = randomUUID();
    const token = auth.signer.sign({ id, type: 'staff', permissions }).token;
    return { id, headers: { authorization: `Bearer ${token}` } };
  };
  return { app, auth, database, db: database.db, services, member, staff };
}

export const migrate = (database: Parameters<typeof runMigrations>[0]) =>
  runMigrations(database, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });

type Ctx = ReturnType<typeof createTestContext>;

/** The online answers from the designs (Tolu: moderate, 14 of 32). */
export const TOLU_ANSWERS: Record<string, unknown> = {
  main_goal: 'lose_weight',
  body: { heightCm: 170, weightKg: 105, dateOfBirth: '1984-03-14', units: 'metric' },
  tried_before: ['calorie_counting', 'keto_low_carb', 'gym_trainer', 'weight_loss_app'],
  high_blood_pressure: {
    answer: 'yes',
    medication: 'yes_prescribed',
    medicationName: 'Lisinopril, 10 mg once a day',
  },
  late_eating: 4,
  emotional_eating: 'sometimes',
};

/** Starts a guest assessment; returns its ID and the guest headers. */
export async function startGuest(app: Ctx['app']) {
  const res = await request(app).post('/v1/assessments').send({});
  if (res.status !== 201) throw new Error(`start ${res.status} ${JSON.stringify(res.body)}`);
  return {
    id: res.body.assessment.id as string,
    token: res.body.guestToken as string,
    headers: { 'x-assessment-token': res.body.guestToken as string },
  };
}

/** Answers every question in `answers` through the API. */
export async function answerAll(
  app: Ctx['app'],
  id: string,
  headers: Record<string, string>,
  answers: Record<string, unknown> = TOLU_ANSWERS,
) {
  for (const [key, value] of Object.entries(answers)) {
    const res = await request(app)
      .put(`/v1/assessments/${id}/answers/${key}`)
      .set(headers)
      .send({ value });
    if (res.status !== 200)
      throw new Error(`answer ${key} ${res.status} ${JSON.stringify(res.body)}`);
  }
}

export async function latestEvent(db: Ctx['db'], type: string, assessmentId: string) {
  const [row] = await db
    .select()
    .from(outboxMessages)
    .where(
      and(
        eq(outboxMessages.type, type),
        sql`${outboxMessages.payload} ->> 'assessmentId' = ${assessmentId}`,
      ),
    )
    .orderBy(desc(outboxMessages.createdAt))
    .limit(1);
  return row?.payload as Record<string, unknown> | undefined;
}
