import { Router } from 'express';
import { authenticate, getPrincipal, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import { updatePreferencesSchema } from './notification-preferences.schemas';
import type { NotificationPreferencesService } from './notification-preferences.service';

const PATH = '/v1/account/notification-preferences';

/** Profile & settings → Notifications tab. */
export function notificationPreferencesRouter(
  preferences: NotificationPreferencesService,
  verifier: TokenVerifier,
): Router {
  const router = Router();
  router.use(PATH, authenticate(verifier));

  /** GET — the table of toggles and quiet hours. */
  router.get(PATH, async (req, res) => {
    res.json(await preferences.get(getPrincipal(req).id));
  });

  /** PUT — "Save preferences". Send changed rows only, or all of them. */
  router.put(PATH, async (req, res) => {
    const input = parse(updatePreferencesSchema, req.body);
    res.json(await preferences.update(getPrincipal(req).id, input));
  });

  /** DELETE — "Reset to default". */
  router.delete(PATH, async (req, res) => {
    res.json(await preferences.reset(getPrincipal(req).id));
  });

  return router;
}
