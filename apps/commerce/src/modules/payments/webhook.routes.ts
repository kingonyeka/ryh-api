import { Router } from 'express';
import { badRequest } from '@ryh/http';
import type { Provider } from '../../db/schema';
import type { PaymentSyncService } from './payment-sync.service';

const PROVIDERS: readonly Provider[] = ['stripe', 'paystack', 'fake'];

/**
 * POST /v1/webhooks/stripe and /v1/webhooks/paystack: no token (the provider calls us); the
 * signature over the exact body proves who sent it. Answers 200 once handled; any error makes
 * the provider retry later.
 */
export function webhookRouter(sync: PaymentSyncService): Router {
  const router = Router();
  router.post('/v1/webhooks/:provider', async (req, res) => {
    const provider = String(req.params.provider) as Provider;
    if (!PROVIDERS.includes(provider) || !req.rawBody) {
      throw badRequest('Unknown webhook', undefined, 'webhook_invalid');
    }
    const headers = Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]),
    );
    res.json(await sync.handleWebhook(provider, req.rawBody, headers));
  });
  return router;
}
