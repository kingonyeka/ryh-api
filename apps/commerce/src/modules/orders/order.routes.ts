import { Router } from 'express';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { authenticate, getPrincipal, requireActorType, type TokenVerifier } from '@ryh/auth';
import { AppError, parse } from '@ryh/http';
import type { CommerceSchema } from '../../db/schema';
import type { PaymentProviders } from '../../payments/providers';
import { idempotencyKeyOf, withIdempotency } from '../../shared/idempotency';
import type { PaymentSyncService } from '../payments/payment-sync.service';
import type { ProductService } from '../products/product.service';
import { loadOwnOrder } from './order-view';
import {
  checkoutSchema,
  installmentParamsSchema,
  orderListSchema,
  orderParamsSchema,
  receiptParamsSchema,
  receiptQuerySchema,
} from './order.schemas';
import type { OrderService } from './order.service';
import { buildReceipt, renderReceiptHtml } from './receipt';
import { z } from 'zod';

export interface MemberRoutesDeps {
  db: NodePgDatabase<CommerceSchema>;
  verifier: TokenVerifier;
  orders: OrderService;
  products: ProductService;
  providers: PaymentProviders;
  sync: PaymentSyncService;
}

const catalogQuery = z.object({
  currency: z.enum(['USD', 'NGN']).optional(),
  kind: z.enum(['consultation', 'video', 'program', 'other']).optional(),
  refId: z.string().trim().max(100).optional(),
});

/** The shop (public), checkout and "My orders" (members). */
export function memberRouter({
  db,
  verifier,
  orders,
  products,
  providers,
  sync,
}: MemberRoutesDeps): Router {
  const router = Router();

  /** GET /v1/products — what can be bought, with prices. `?currency=NGN&kind=program`. */
  router.get('/v1/products', async (req, res) => {
    res.json({
      products: await products.catalog(parse(catalogQuery, req.query)),
      currencies: providers.currencies(),
    });
  });

  /** GET /v1/products/:idOrSlug */
  router.get('/v1/products/:idOrSlug', async (req, res) => {
    res.json(await products.getPublic(String(req.params.idOrSlug)));
  });

  const member = [authenticate(verifier), requireActorType('client')];
  router.use('/v1/checkout', ...member);
  router.use('/v1/orders', ...member);

  /** POST /v1/checkout — creates the order and returns the provider's checkout link. */
  router.post('/v1/checkout', async (req, res) => {
    const input = parse(checkoutSchema, req.body);
    const principal = getPrincipal(req);
    if (!principal.email) {
      // Tokens from before commerce existed carry no email; a refresh fixes it.
      throw new AppError(401, 'token_outdated', 'Please sign in again to continue', undefined);
    }
    const response = await withIdempotency(
      db,
      { scope: `checkout:${principal.id}`, key: idempotencyKeyOf(req), body: input },
      async () => ({
        status: 201,
        body: await orders.checkout({ id: principal.id, email: principal.email! }, input),
      }),
    );
    res.status(response.status).json(response.body);
  });

  /** GET /v1/orders — "My orders", newest first. */
  router.get('/v1/orders', async (req, res) => {
    res.json(await orders.list(getPrincipal(req).id, parse(orderListSchema, req.query)));
  });

  router.get('/v1/orders/:id', async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await orders.get(getPrincipal(req).id, id));
  });

  /** POST /v1/orders/:id/sync — back from checkout: ask the provider now, don't wait. */
  router.post('/v1/orders/:id/sync', async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    await loadOwnOrder(db, id, getPrincipal(req).id);
    await sync.syncOrder(id);
    res.json(await orders.get(getPrincipal(req).id, id));
  });

  /** POST /v1/orders/:id/installments/:number/pay — "Pay now" for the next installment. */
  router.post('/v1/orders/:id/installments/:number/pay', async (req, res) => {
    const { id, number } = parse(installmentParamsSchema, req.params);
    const userId = getPrincipal(req).id;
    const response = await withIdempotency(
      db,
      { scope: `pay:${userId}`, key: idempotencyKeyOf(req), body: { id, number } },
      async () => ({
        status: 200,
        body: { payment: await orders.payInstallment(userId, id, number) },
      }),
    );
    res.status(response.status).json(response.body);
  });

  /** POST /v1/orders/:id/cancel — abandon an order that was never paid. */
  router.post('/v1/orders/:id/cancel', async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await orders.cancelUnpaid(getPrincipal(req).id, id));
  });

  /** GET /v1/orders/:id/payments/:paymentId/receipt — JSON, or `?format=html` to print. */
  router.get('/v1/orders/:id/payments/:paymentId/receipt', async (req, res) => {
    const { id, paymentId } = parse(receiptParamsSchema, req.params);
    const { format } = parse(receiptQuerySchema, req.query);
    const receipt = buildReceipt(await loadOwnOrder(db, id, getPrincipal(req).id), paymentId);
    if (format === 'html') res.type('html').send(renderReceiptHtml(receipt));
    else res.json(receipt);
  });

  return router;
}
