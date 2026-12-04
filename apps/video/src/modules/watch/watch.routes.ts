import { Router } from 'express';
import { z } from 'zod';
import {
  authenticate,
  getPrincipal,
  optionalAuthenticate,
  requireActorType,
  type TokenVerifier,
} from '@ryh/auth';
import { parse } from '@ryh/http';
import type { WatchService } from './watch.service';

const videoParams = z.object({ id: z.string().regex(/^[a-z0-9-]{1,100}$/i, 'Not a video') });
const progressBody = z.object({ positionSeconds: z.coerce.number().int().min(0).max(86_400) });

/** Watching. Registered before the catalog's /v1/videos/:slug, so these fixed paths win. */
export function watchRouter(
  watch: WatchService,
  verifier: TokenVerifier,
  options: { fakeProvider: boolean },
): Router {
  const router = Router();
  const member = [authenticate(verifier), requireActorType('client')];

  /** GET /v1/videos/library — "My videos". */
  router.get('/v1/videos/library', ...member, async (req, res) => {
    res.json(await watch.library(getPrincipal(req).id));
  });

  /** GET /v1/videos/continue-watching — the home page row. */
  router.get('/v1/videos/continue-watching', ...member, async (req, res) => {
    res.json(await watch.continueWatching(getPrincipal(req).id));
  });

  /** POST /v1/videos/:id/playback — the player (free: anyone; premium: owners). */
  router.post('/v1/videos/:id/playback', optionalAuthenticate(verifier), async (req, res) => {
    const { id } = parse(videoParams, req.params);
    const userId = req.auth?.type === 'client' ? req.auth.id : undefined;
    res.json(await watch.playback(id, userId));
  });

  /** PUT /v1/videos/:id/progress — every ~15 s and on pause. */
  router.put('/v1/videos/:id/progress', ...member, async (req, res) => {
    const { id } = parse(videoParams, req.params);
    const { positionSeconds } = parse(progressBody, req.body);
    res.json(await watch.saveProgress(getPrincipal(req).id, id, positionSeconds));
  });

  /** Local only: what the fake provider's player URL opens (and its "upload" URL accepts). */
  if (options.fakeProvider) {
    router.get('/v1/videos/dev-player/:id', (req, res) => {
      const { id } = parse(videoParams, req.params);
      res
        .type('html')
        .send(
          `<!doctype html><title>Test player</title><body style="font:16px system-ui;padding:40px"><h1>Test player</h1><p>Video <code>${id}</code>. With VIDEO_PROVIDER=vimeo this is the Vimeo player.</p></body>`,
        );
    });
    router.patch('/v1/videos/dev-upload/:id', (_req, res) => {
      res.status(204).set('Upload-Offset', '0').end();
    });
  }

  return router;
}
