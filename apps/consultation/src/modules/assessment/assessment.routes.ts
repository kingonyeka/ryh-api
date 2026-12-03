import { Router, type Request } from 'express';
import {
  authenticate,
  getPrincipal,
  optionalAuthenticate,
  requireActorType,
  requirePermission,
  type TokenVerifier,
} from '@ryh/auth';
import { AppError, parse } from '@ryh/http';
import {
  adminListQuery,
  answerBody,
  answerParams,
  emailBody,
  idParams,
  startBody,
} from './assessment.schemas';
import type { Access, AssessmentService } from './assessment.service';
import { MAX_SCORE, ONLINE_QUESTIONS, publicQuestion, QUESTIONS, SECTIONS } from './question-bank';
import { LEVELS } from './profile';

const GUEST_HEADER = 'x-assessment-token';

/** Members are recognised by their token; guests by the X-Assessment-Token header. */
const accessOf = (req: Request): Access => {
  const principal = req.auth;
  if (principal && principal.type !== 'client') {
    throw new AppError(403, 'forbidden', 'Staff use the admin endpoints', undefined);
  }
  const guestToken = req.header(GUEST_HEADER)?.trim();
  return { userId: principal?.id, guestToken: guestToken || undefined };
};

/** The health assessment (anyone) and its admin side (Dr. Dieter's team). */
export function assessmentRouter(verifier: TokenVerifier, assessments: AssessmentService): Router {
  const router = Router();

  /** GET /v1/assessment/questions — the online questions, sections and scale. Public. */
  router.get('/v1/assessment/questions', (_req, res) => {
    res.json({
      sections: SECTIONS.filter((s) => s.source === 'online').map(({ key, title }) => ({
        key,
        title,
      })),
      questions: ONLINE_QUESTIONS.map(publicQuestion),
      total: ONLINE_QUESTIONS.length,
      estimatedSeconds: 120,
      scale: {
        maxScore: MAX_SCORE,
        levels: LEVELS.map(({ key, label, min, max }) => ({ key, label, min, max })),
      },
    });
  });

  const anyone = optionalAuthenticate(verifier);

  /** POST /v1/assessments — start (or resume, for members). Guests get a token: keep it. */
  router.post('/v1/assessments', anyone, async (req, res) => {
    const access = accessOf(req);
    const { restart } = parse(startBody, req.body ?? {});
    const principal = req.auth;
    const result = await assessments.start(
      { userId: access.userId },
      { fullName: principal?.name, email: principal?.email },
      restart,
    );
    res.status(result.created ? 201 : 200).json({
      assessment: result.assessment,
      ...(result.guestToken ? { guestToken: result.guestToken } : {}),
    });
  });

  /** GET /v1/assessments/latest — the member's latest profile (dashboard). */
  router.get(
    '/v1/assessments/latest',
    authenticate(verifier),
    requireActorType('client'),
    async (req, res) => {
      res.json(await assessments.latestForUser(getPrincipal(req).id));
    },
  );

  /** GET /v1/assessments — the member's assessments, newest first (Reports). */
  router.get(
    '/v1/assessments',
    authenticate(verifier),
    requireActorType('client'),
    async (req, res) => {
      res.json({ assessments: await assessments.listForUser(getPrincipal(req).id) });
    },
  );

  router.get('/v1/assessments/:id', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await assessments.view(await assessments.load(id, accessOf(req))));
  });

  /** PUT /v1/assessments/:id/answers/:key { value } — autosave ("Saved"). null = skip. */
  router.put('/v1/assessments/:id/answers/:key', anyone, async (req, res) => {
    const { id, key } = parse(answerParams, req.params);
    const { value } = parse(answerBody, req.body);
    res.json(await assessments.answer(id, accessOf(req), key, value));
  });

  /** POST /v1/assessments/:id/submit — "Submit answers": scores them. */
  router.post('/v1/assessments/:id/submit', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await assessments.submit(id, accessOf(req)));
  });

  router.get('/v1/assessments/:id/profile', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json((await assessments.profile(id, accessOf(req))).profile);
  });

  /** GET /v1/assessments/:id/profile/pdf — "Download PDF". */
  router.get('/v1/assessments/:id/profile/pdf', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const { pdf, filename } = await assessments.pdf(id, accessOf(req));
    res
      .type('application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .setHeader('Cache-Control', 'private, no-store')
      .send(pdf);
  });

  /** POST /v1/assessments/:id/profile/email — "Email my profile" (with the PDF). */
  router.post('/v1/assessments/:id/profile/email', anyone, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const body = parse(emailBody, req.body ?? {});
    const access = accessOf(req);
    const principal = req.auth;
    const to = principal
      ? { email: principal.email, fullName: principal.name }
      : { email: body.email, fullName: body.fullName };
    res.status(202).json(await assessments.emailProfile(id, access, to));
  });

  /** POST /v1/assessments/:id/claim — after signing up: a guest assessment becomes yours. */
  router.post(
    '/v1/assessments/:id/claim',
    authenticate(verifier),
    requireActorType('client'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      const guestToken = req.header(GUEST_HEADER)?.trim();
      if (!guestToken) {
        throw new AppError(
          400,
          'guest_token_required',
          'Send the X-Assessment-Token header',
          undefined,
        );
      }
      const principal = getPrincipal(req);
      res.json(
        await assessments.claim(id, principal.id, guestToken, {
          fullName: principal.name,
          email: principal.email,
        }),
      );
    },
  );

  // ── Dr. Dieter's team ──────────────────────────────────────────────────────────────────────
  const staff = [authenticate(verifier), requireActorType('staff')];

  /** GET /v1/admin/assessment/questions — all 12, including the ones asked on the call. */
  router.get(
    '/v1/admin/assessment/questions',
    ...staff,
    requirePermission('consultations:read'),
    (_req, res) => {
      res.json({
        sections: SECTIONS.map(({ key, title, source }) => ({ key, title, source })),
        questions: QUESTIONS.map(publicQuestion),
      });
    },
  );

  router.get(
    '/v1/admin/assessments',
    ...staff,
    requirePermission('consultations:read'),
    async (req, res) => {
      res.json(await assessments.adminList(parse(adminListQuery, req.query)));
    },
  );

  router.get(
    '/v1/admin/assessments/:id',
    ...staff,
    requirePermission('consultations:read'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      res.json(await assessments.adminGet(id));
    },
  );

  /** PUT /v1/admin/assessments/:id/answers/:key { value } — an answer given on the call. */
  router.put(
    '/v1/admin/assessments/:id/answers/:key',
    ...staff,
    requirePermission('consultations:manage'),
    async (req, res) => {
      const { id, key } = parse(answerParams, req.params);
      const { value } = parse(answerBody, req.body);
      res.json(await assessments.recordCallAnswer(id, getPrincipal(req).id, key, value));
    },
  );

  /** POST /v1/admin/assessments/:id/complete — score everything: the full profile. */
  router.post(
    '/v1/admin/assessments/:id/complete',
    ...staff,
    requirePermission('consultations:manage'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      res.json(await assessments.complete(id, getPrincipal(req).id));
    },
  );

  router.get(
    '/v1/admin/assessments/:id/profile/pdf',
    ...staff,
    requirePermission('consultations:read'),
    async (req, res) => {
      const { id } = parse(idParams, req.params);
      const detail = await assessments.adminGet(id);
      const { pdf, filename } = await assessments.pdf(id, {
        userId: detail.userId ?? undefined,
        asStaff: true,
      });
      res
        .type('application/pdf')
        .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        .setHeader('Cache-Control', 'private, no-store')
        .send(pdf);
    },
  );

  return router;
}
