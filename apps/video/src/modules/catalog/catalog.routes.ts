import { Router } from 'express';
import { z } from 'zod';
import { optionalAuthenticate, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import type { CatalogService } from './catalog.service';

const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,100}$/) });

/** The catalog is public; with a token, each video also says whether the member owns it. */
export function catalogRouter(catalog: CatalogService, verifier: TokenVerifier): Router {
  const router = Router();
  router.use('/v1/videos', optionalAuthenticate(verifier));

  /** GET /v1/videos — published free and premium videos, in catalog order. */
  router.get('/v1/videos', async (req, res) => {
    res.json({ videos: await catalog.list(req.auth?.id) });
  });

  /** GET /v1/videos/:slug — one video's details page. */
  router.get('/v1/videos/:slug', async (req, res) => {
    const { slug } = parse(slugParams, req.params);
    res.json(await catalog.get(slug, req.auth?.id));
  });

  return router;
}
