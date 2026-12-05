import { Router } from 'express';
import { z } from 'zod';
import {
  authenticate,
  getPrincipal,
  requireActorType,
  requirePermission,
  type TokenVerifier,
} from '@ryh/auth';
import { parse } from '@ryh/http';
import { fileUpload } from '../storage/upload';
import type { AssignmentService } from './assignments/assignment.service';
import type { ClassService } from './classes/class.service';
import type { CohortService } from './cohorts/cohort.service';
import type { EnrolmentService } from './enrolments/enrolment.service';
import type { ProgramService } from './program/program.service';
import type { QuizService } from './quizzes/quiz.service';
import type { WaitlistService } from './waitlist/waitlist.service';

export interface AdminRouterDeps {
  program: ProgramService;
  cohorts: CohortService;
  enrolments: EnrolmentService;
  classes: ClassService;
  assignments: AssignmentService;
  quizzes: QuizService;
  waitlist: WaitlistService;
  verifier: TokenVerifier;
}

const id = z.object({ id: z.uuid() });
const week = z.object({ week: z.coerce.number().int().min(1).max(52) });
const weekFile = week.extend({ fileId: z.uuid() });
const isoDate = z.iso.date();
const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const text = (max: number) => z.string().trim().min(1).max(max);

const weekBody = z
  .object({
    title: text(160),
    summary: z.string().trim().max(2000),
    lessons: z
      .array(
        z.object({
          title: text(160),
          minutes: z.coerce.number().int().min(1).max(240),
          videoId: z.string().trim().max(100).nullable().optional(),
        }),
      )
      .max(10),
  })
  .partial();
const assignmentBody = z.object({
  title: text(160),
  instructions: z.string().trim().max(5000),
  questions: z
    .array(
      z.object({
        key: z
          .string()
          .regex(/^[\w-]{1,40}$/)
          .optional(),
        prompt: text(500),
      }),
    )
    .min(1)
    .max(10),
  lookFor: z.array(text(200)).max(10).default([]),
  minutes: z.coerce.number().int().min(1).max(600).default(15),
});
const quizBody = z.object({
  title: text(160),
  passPercent: z.coerce.number().int().min(0).max(100).default(80),
  questions: z
    .array(
      z.object({
        key: z
          .string()
          .regex(/^[\w-]{1,40}$/)
          .optional(),
        prompt: text(500),
        options: z
          .array(
            z.object({
              key: z
                .string()
                .regex(/^[\w-]{1,10}$/)
                .optional(),
              text: text(300),
            }),
          )
          .min(2)
          .max(6),
        /** Index of the right option (0 = the first). */
        answer: z.coerce.number().int().min(0).max(5),
        explanation: z.string().trim().max(1000).default(''),
      }),
    )
    .min(1)
    .max(20),
});
const cohortBody = z.object({
  name: text(80).optional(),
  startsOn: isoDate,
  firstClassAt: instant,
  welcomeCallAt: instant.nullable().optional(),
  classMinutes: z.coerce.number().int().min(15).max(240).optional(),
  capacity: z.coerce.number().int().min(1).max(200).optional(),
  timeZone: z.string().trim().min(3).max(60).optional(),
  signupsOpenAt: instant.nullable().optional(),
  status: z.enum(['draft', 'open']).optional(),
});
const cohortChanges = z
  .object({
    name: text(80),
    capacity: z.coerce.number().int().min(1).max(200),
    status: z.enum(['draft', 'open', 'closed', 'cancelled']),
    signupsOpenAt: instant.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const sessionChanges = z
  .object({
    startsAt: instant,
    minutes: z.coerce.number().int().min(15).max(240),
    title: text(160),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const cancelBody = z.object({ reason: z.string().trim().max(500).optional() });
const hostBody = z.object({ name: text(60).optional() });
const enrolBody = z.object({
  userId: z.uuid(),
  email: z.email().optional(),
  displayName: text(120).optional(),
});
const statusBody = z.object({ status: z.enum(['active', 'paused', 'cancelled']) });
const queueQuery = z.object({
  status: z.enum(['submitted', 'reviewed']).default('submitted'),
  cohortId: z.uuid().optional(),
});
const reviewBody = z.object({
  feedback: text(5000),
  focusNext: z.string().trim().max(300).optional(),
  reviewerName: text(80).optional(),
});

/**
 * The admin app's coaching screens. programs:manage → content and cohorts; enrolments:read /
 * enrolments:manage → members; coaching:teach → running classes and reviewing assignments.
 */
export function adminRouter(deps: AdminRouterDeps): Router {
  const { program, cohorts, enrolments, classes, assignments, quizzes, waitlist, verifier } = deps;
  const router = Router();
  const staff = [authenticate(verifier), requireActorType('staff')];
  const content = [...staff, requirePermission('programs:manage')];
  const read = [...staff, requirePermission('enrolments:read')];
  const manage = [...staff, requirePermission('enrolments:manage')];
  const teach = [...staff, requirePermission('coaching:teach')];

  // ── content ──────────────────────────────────────────────────────────────────────────────
  router.get('/v1/admin/coaching/program', ...content, async (_req, res) => {
    res.json(await program.adminView());
  });
  router.patch('/v1/admin/coaching/program/weeks/:week', ...content, async (req, res) => {
    res.json(await program.updateWeek(parse(week, req.params).week, parse(weekBody, req.body)));
  });
  router.post(
    '/v1/admin/coaching/program/weeks/:week/resources',
    ...content,
    fileUpload(),
    async (req, res) => {
      res.status(201).json(await program.addResource(parse(week, req.params).week, req.file!));
    },
  );
  router.delete(
    '/v1/admin/coaching/program/weeks/:week/resources/:fileId',
    ...content,
    async (req, res) => {
      const p = parse(weekFile, req.params);
      await program.removeResource(p.week, p.fileId);
      res.status(204).end();
    },
  );
  router.put('/v1/admin/coaching/program/weeks/:week/assignment', ...content, async (req, res) => {
    res.json(
      await program.setAssignment(parse(week, req.params).week, parse(assignmentBody, req.body)),
    );
  });
  router.post(
    '/v1/admin/coaching/program/weeks/:week/assignment/template',
    ...content,
    fileUpload(),
    async (req, res) => {
      res
        .status(201)
        .json(await program.setAssignmentTemplate(parse(week, req.params).week, req.file!));
    },
  );
  router.put('/v1/admin/coaching/program/weeks/:week/quiz', ...content, async (req, res) => {
    res.json(await program.setQuiz(parse(week, req.params).week, parse(quizBody, req.body)));
  });

  // ── cohorts and classes ──────────────────────────────────────────────────────────────────
  router.get('/v1/admin/coaching/cohorts', ...read, async (_req, res) => {
    res.json(await cohorts.list());
  });
  router.post('/v1/admin/coaching/cohorts', ...content, async (req, res) => {
    res.status(201).json(await cohorts.create(parse(cohortBody, req.body)));
  });
  router.get('/v1/admin/coaching/cohorts/:id', ...read, async (req, res) => {
    res.json(await cohorts.detail(parse(id, req.params).id));
  });
  router.patch('/v1/admin/coaching/cohorts/:id', ...content, async (req, res) => {
    res.json(await cohorts.update(parse(id, req.params).id, parse(cohortChanges, req.body)));
  });
  router.patch('/v1/admin/coaching/sessions/:id', ...content, async (req, res) => {
    res.json(await cohorts.moveSession(parse(id, req.params).id, parse(sessionChanges, req.body)));
  });
  router.post('/v1/admin/coaching/sessions/:id/cancel', ...content, async (req, res) => {
    res.json(
      await cohorts.cancelSession(
        parse(id, req.params).id,
        parse(cancelBody, req.body ?? {}).reason,
      ),
    );
  });
  router.post(
    '/v1/admin/coaching/sessions/:id/slides',
    ...teach,
    fileUpload(),
    async (req, res) => {
      res.status(201).json(await classes.setSlides(parse(id, req.params).id, req.file!));
    },
  );

  /** Dr. Dieter's side of a live class. */
  router.post('/v1/admin/coaching/sessions/:id/join', ...teach, async (req, res) => {
    const { name } = parse(hostBody, req.body ?? {});
    res.json(await classes.hostJoin(parse(id, req.params).id, getPrincipal(req).id, name));
  });
  router.post('/v1/admin/coaching/sessions/:id/end', ...teach, async (req, res) => {
    res.json(await classes.end(parse(id, req.params).id));
  });
  router.get('/v1/admin/coaching/sessions/:id/attendance', ...read, async (req, res) => {
    res.json(await classes.attendanceList(parse(id, req.params).id));
  });
  router.post('/v1/admin/coaching/sessions/:id/replay/check', ...teach, async (req, res) => {
    res.json(await classes.checkReplay(parse(id, req.params).id));
  });

  // ── members ──────────────────────────────────────────────────────────────────────────────
  router.post('/v1/admin/coaching/cohorts/:id/enrolments', ...manage, async (req, res) => {
    res
      .status(201)
      .json(await enrolments.enrolByHand(parse(id, req.params).id, parse(enrolBody, req.body)));
  });
  router.patch('/v1/admin/coaching/enrolments/:id', ...manage, async (req, res) => {
    res.json(
      await enrolments.changeStatus(parse(id, req.params).id, parse(statusBody, req.body).status),
    );
  });
  router.get('/v1/admin/coaching/cohorts/:id/quiz-results', ...read, async (req, res) => {
    res.json(await quizzes.cohortResults(parse(id, req.params).id));
  });
  router.get('/v1/admin/coaching/waitlist', ...read, async (_req, res) => {
    res.json(await waitlist.list());
  });

  // ── assignments to review ────────────────────────────────────────────────────────────────
  router.get('/v1/admin/coaching/submissions', ...teach, async (req, res) => {
    const q = parse(queueQuery, req.query);
    res.json(await assignments.queue(q.status, q.cohortId));
  });
  router.get('/v1/admin/coaching/submissions/:id', ...teach, async (req, res) => {
    res.json(await assignments.staffView(parse(id, req.params).id));
  });
  router.post('/v1/admin/coaching/submissions/:id/review', ...teach, async (req, res) => {
    const body = parse(reviewBody, req.body);
    res.json(
      await assignments.review(
        parse(id, req.params).id,
        { id: getPrincipal(req).id, name: body.reviewerName ?? 'Dr. Dieter' },
        body,
      ),
    );
  });

  return router;
}
