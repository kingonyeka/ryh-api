import { Router } from 'express';
import { z } from 'zod';
import { authenticate, getPrincipal, requireActorType, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import { fileUpload } from '../storage/upload';
import type { AssignmentService } from './assignments/assignment.service';
import type { CalendarService } from './calendar/calendar.service';
import type { ClassService } from './classes/class.service';
import type { CohortService } from './cohorts/cohort.service';
import type { OverviewService } from './overview/overview.service';
import type { QuizService } from './quizzes/quiz.service';
import type { WaitlistService } from './waitlist/waitlist.service';

export interface MemberRouterDeps {
  cohorts: CohortService;
  overview: OverviewService;
  classes: ClassService;
  assignments: AssignmentService;
  quizzes: QuizService;
  calendar: CalendarService;
  waitlist: WaitlistService;
  verifier: TokenVerifier;
  fakeRooms: boolean;
}

const id = z.object({ id: z.uuid() });
const enrolmentWeek = z.object({ id: z.uuid(), week: z.coerce.number().int().min(1).max(52) });
const enrolmentWeekFile = enrolmentWeek.extend({ fileId: z.uuid() });
const holdBody = z.object({
  /** Shown to classmates as "Tolu A." (the member's name from their profile). */
  displayName: z.string().trim().min(1).max(120).optional(),
});
const joinBody = z.object({ name: z.string().trim().min(1).max(60).optional() });
const ratingBody = z.object({ rating: z.coerce.number().int().min(1).max(5) });
const progressBody = z.object({ positionSeconds: z.coerce.number().int().min(0).max(86_400) });
const answersBody = z.object({
  answers: z.record(z.string().regex(/^[\w-]{1,40}$/), z.string().max(5000)),
});
const quizAnswerBody = z.object({
  questionKey: z.string().regex(/^[\w-]{1,40}$/),
  option: z.string().regex(/^[\w-]{1,40}$/),
});
const waitlistBody = z.object({ email: z.email().optional() });
const feedToken = z.object({ token: z.string().regex(/^[\w-]{20,64}$/) });

/** Members: sign-up, the dashboard and every tab, live classes, replays, assignments, quizzes. */
export function memberRouter(deps: MemberRouterDeps): Router {
  const { cohorts, overview, classes, assignments, quizzes, calendar, waitlist, verifier } = deps;
  const router = Router();
  const member = [authenticate(verifier), requireActorType('client')];
  const userId = (req: Parameters<typeof getPrincipal>[0]) => getPrincipal(req).id;

  // ── public ───────────────────────────────────────────────────────────────────────────────
  /** GET /v1/coaching/program — the landing page (no sign-in needed). */
  router.get('/v1/coaching/program', async (_req, res) => {
    res.json(await cohorts.landing());
  });

  /** GET /v1/coaching/cohorts — "Pick your start date". */
  router.get('/v1/coaching/cohorts', async (_req, res) => {
    res.json({ cohorts: await cohorts.upcoming() });
  });

  /** GET /v1/coaching/calendar/:token.ics — the calendar subscription (the token is the key). */
  router.get('/v1/coaching/calendar/:file', async (req, res) => {
    const { token } = parse(feedToken, { token: req.params.file.replace(/\.ics$/, '') });
    res.type('text/calendar; charset=utf-8').set('Cache-Control', 'private, max-age=900');
    res.send(await calendar.feed(token));
  });

  // ── signed in ────────────────────────────────────────────────────────────────────────────
  /** GET /v1/coaching/me — the member's enrolments, current hold and waitlist place. */
  router.get('/v1/coaching/me', ...member, async (req, res) => {
    res.json(await overview.me(userId(req)));
  });

  /** POST /v1/coaching/cohorts/:id/holds — hold a place for 15 minutes, then pay in commerce. */
  router.post('/v1/coaching/cohorts/:id/holds', ...member, async (req, res) => {
    const { id: cohortId } = parse(id, req.params);
    const { displayName } = parse(holdBody, req.body ?? {});
    res.status(201).json(await cohorts.hold(cohortId, userId(req), displayName ?? null));
  });

  /** DELETE /v1/coaching/holds/:id — "Back": let the place go. */
  router.delete('/v1/coaching/holds/:id', ...member, async (req, res) => {
    await cohorts.release(parse(id, req.params).id, userId(req));
    res.status(204).end();
  });

  /** Waitlist: GET (status), POST (join), DELETE (leave). */
  router.get('/v1/coaching/waitlist', ...member, async (req, res) => {
    res.json(await waitlist.status(userId(req)));
  });
  router.post('/v1/coaching/waitlist', ...member, async (req, res) => {
    const { email } = parse(waitlistBody, req.body ?? {});
    res.status(201).json(await waitlist.join(userId(req), email));
  });
  router.delete('/v1/coaching/waitlist', ...member, async (req, res) => {
    await waitlist.leave(userId(req));
    res.status(204).end();
  });

  /** POST /v1/coaching/calendar — a private calendar link (Google, Apple, Outlook). */
  router.post('/v1/coaching/calendar', ...member, async (req, res) => {
    res.json(await calendar.link(userId(req)));
  });

  // ── one enrolment ────────────────────────────────────────────────────────────────────────
  /** GET /v1/coaching/enrolments/:id — the dashboard and the Overview tab. */
  router.get('/v1/coaching/enrolments/:id', ...member, async (req, res) => {
    res.json(await overview.overview(parse(id, req.params).id, userId(req)));
  });
  router.get('/v1/coaching/enrolments/:id/schedule', ...member, async (req, res) => {
    res.json(await overview.schedule(parse(id, req.params).id, userId(req)));
  });
  router.get('/v1/coaching/enrolments/:id/replays', ...member, async (req, res) => {
    res.json(await overview.replays(parse(id, req.params).id, userId(req)));
  });

  router.get('/v1/coaching/enrolments/:id/assignments', ...member, async (req, res) => {
    res.json(await assignments.list(parse(id, req.params).id, userId(req)));
  });
  router.get('/v1/coaching/enrolments/:id/assignments/:week', ...member, async (req, res) => {
    const p = parse(enrolmentWeek, req.params);
    res.json(await assignments.detail(p.id, userId(req), p.week));
  });
  /** PUT …/assignments/:week — "Save draft" (answers by question key). */
  router.put('/v1/coaching/enrolments/:id/assignments/:week', ...member, async (req, res) => {
    const p = parse(enrolmentWeek, req.params);
    const { answers } = parse(answersBody, req.body);
    res.json(await assignments.saveDraft(p.id, userId(req), p.week, answers));
  });
  /** POST …/assignments/:week/files — "Attach your log" (multipart, field "file", 10 MB). */
  router.post(
    '/v1/coaching/enrolments/:id/assignments/:week/files',
    ...member,
    fileUpload(),
    async (req, res) => {
      const p = parse(enrolmentWeek, req.params);
      res.status(201).json(await assignments.addFile(p.id, userId(req), p.week, req.file!));
    },
  );
  router.delete(
    '/v1/coaching/enrolments/:id/assignments/:week/files/:fileId',
    ...member,
    async (req, res) => {
      const p = parse(enrolmentWeekFile, req.params);
      await assignments.removeFile(p.id, userId(req), p.week, p.fileId);
      res.status(204).end();
    },
  );
  router.post(
    '/v1/coaching/enrolments/:id/assignments/:week/submit',
    ...member,
    async (req, res) => {
      const p = parse(enrolmentWeek, req.params);
      res.json(await assignments.submit(p.id, userId(req), p.week));
    },
  );

  router.get('/v1/coaching/enrolments/:id/quizzes', ...member, async (req, res) => {
    res.json(await quizzes.list(parse(id, req.params).id, userId(req)));
  });
  /** POST …/quizzes/:week/attempts — "Start quiz" (or carry on). */
  router.post('/v1/coaching/enrolments/:id/quizzes/:week/attempts', ...member, async (req, res) => {
    const p = parse(enrolmentWeek, req.params);
    res.status(201).json(await quizzes.start(p.id, userId(req), p.week));
  });
  router.get('/v1/coaching/quiz-attempts/:id', ...member, async (req, res) => {
    res.json(await quizzes.result(parse(id, req.params).id, userId(req)));
  });
  router.put('/v1/coaching/quiz-attempts/:id/answers', ...member, async (req, res) => {
    const { questionKey, option } = parse(quizAnswerBody, req.body);
    res.json(await quizzes.answer(parse(id, req.params).id, userId(req), questionKey, option));
  });
  router.post('/v1/coaching/quiz-attempts/:id/submit', ...member, async (req, res) => {
    res.json(await quizzes.submit(parse(id, req.params).id, userId(req)));
  });

  // ── classes ──────────────────────────────────────────────────────────────────────────────
  /** GET /v1/coaching/sessions/:id — the pre-join lobby. */
  router.get('/v1/coaching/sessions/:id', ...member, async (req, res) => {
    res.json(await classes.lobby(parse(id, req.params).id, userId(req)));
  });
  /** POST /v1/coaching/sessions/:id/join — "Join class": the room and a token. */
  router.post('/v1/coaching/sessions/:id/join', ...member, async (req, res) => {
    const { name } = parse(joinBody, req.body ?? {});
    res.json(await classes.join(parse(id, req.params).id, userId(req), name));
  });
  router.put('/v1/coaching/sessions/:id/rating', ...member, async (req, res) => {
    const { rating } = parse(ratingBody, req.body);
    res.json(await classes.rate(parse(id, req.params).id, userId(req), rating));
  });
  /** POST /v1/coaching/sessions/:id/replay — "Watch replay": the private player. */
  router.post('/v1/coaching/sessions/:id/replay', ...member, async (req, res) => {
    res.json(await classes.playReplay(parse(id, req.params).id, userId(req)));
  });
  router.put('/v1/coaching/sessions/:id/replay/progress', ...member, async (req, res) => {
    const { positionSeconds } = parse(progressBody, req.body);
    res.json(
      await classes.saveReplayProgress(parse(id, req.params).id, userId(req), positionSeconds),
    );
  });
  router.get('/v1/coaching/sessions/:id/transcript', ...member, async (req, res) => {
    res.json(await classes.transcript(parse(id, req.params).id, userId(req)));
  });

  /** Local only: what the fake provider's room and recording links open. */
  if (deps.fakeRooms) {
    router.get('/v1/coaching/dev-room/:name', (req, res) => {
      const name = String(req.params.name).replace(/[^\w-]/g, '');
      res
        .type('html')
        .send(
          `<!doctype html><title>Test class</title><body style="font:16px system-ui;padding:40px"><h1>Test class room</h1><p>Room <code>${name}</code>. With CLASSES_PROVIDER=daily this is the Daily group call.</p></body>`,
        );
    });
    router.get('/v1/coaching/dev-recording/:file', (_req, res) => {
      res.type('video/mp4').send(Buffer.alloc(0));
    });
  }

  return router;
}
