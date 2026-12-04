import { Router } from 'express';
import {
  authenticate,
  getPrincipal,
  requireActorType,
  requirePermission,
  type TokenVerifier,
} from '@ryh/auth';
import { parse } from '@ryh/http';
import { idParams } from '../booking/booking.schemas';
import { vttToText } from '../visits/video';
import {
  answersBody,
  editBody,
  notesBody,
  queueQuery,
  reportParams,
  transcriptBody,
} from './report.schemas';
import type { ReportService } from './report.service';

/** Reports: the member reads and downloads; Dr. Dieter drafts (with AI), edits, publishes. */
export function reportRouter(verifier: TokenVerifier, reports: ReportService): Router {
  const router = Router();
  const member = [authenticate(verifier), requireActorType('client')];

  /** GET /v1/reports — "Reports": published ones, newest first. */
  router.get('/v1/reports', ...member, async (req, res) => {
    res.json(await reports.listForUser(getPrincipal(req).id));
  });

  router.get('/v1/reports/:id', ...member, async (req, res) => {
    const { id } = parse(reportParams, req.params);
    res.json(await reports.getForUser(id, getPrincipal(req).id));
  });

  /** GET /v1/reports/:id/pdf — "Share" / "Download". */
  router.get('/v1/reports/:id/pdf', ...member, async (req, res) => {
    const { id } = parse(reportParams, req.params);
    const { filename, pdf } = await reports.pdf(id, getPrincipal(req).id);
    res
      .type('application/pdf')
      .set('Content-Disposition', `attachment; filename="${filename}"`)
      .set('Cache-Control', 'private, no-store')
      .send(pdf);
  });

  // ── Dr. Dieter and the care team ───────────────────────────────────────────────────────────
  const staff = [authenticate(verifier), requireActorType('staff')];
  const read = [...staff, requirePermission('consultations:read')];
  const write = [...staff, requirePermission('visits:conduct')];

  /** GET /v1/admin/reports?status= — reports to review. */
  router.get('/v1/admin/reports', ...read, async (req, res) => {
    res.json(await reports.queue(parse(queueQuery, req.query).status));
  });

  /** GET /v1/admin/visits/:id/report — transcript, AI draft, suggested call answers, content. */
  router.get('/v1/admin/visits/:id/report', ...read, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await reports.staffView(id));
  });

  /** PUT /v1/admin/visits/:id/transcript — paste or upload one (no Daily transcript). */
  router.put('/v1/admin/visits/:id/transcript', ...write, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const { text } = parse(transcriptBody, req.body);
    await reports.receiveTranscript(id, /-->/.test(text) ? vttToText(text) : text, 'manual');
    res.json(await reports.staffView(id));
  });

  router.put('/v1/admin/visits/:id/report/notes', ...write, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await reports.setNotes(id, parse(notesBody, req.body).clinicianNotes));
  });

  /** POST /v1/admin/visits/:id/report/draft — "Draft with AI" (again). Poll for draft_ready. */
  router.post('/v1/admin/visits/:id/report/draft', ...write, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.status(202).json(await reports.requestDraft(id));
  });

  router.put('/v1/admin/visits/:id/report', ...write, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await reports.edit(id, parse(editBody, req.body)));
  });

  /** POST /v1/admin/visits/:id/report/answers — confirm the call answers; re-scores the profile. */
  router.post('/v1/admin/visits/:id/report/answers', ...write, async (req, res) => {
    const { id } = parse(idParams, req.params);
    const { answers } = parse(answersBody, req.body);
    res.json(await reports.applyAnswers(id, getPrincipal(req).id, answers));
  });

  router.post('/v1/admin/visits/:id/report/publish', ...write, async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await reports.publish(id, getPrincipal(req).id));
  });

  return router;
}
