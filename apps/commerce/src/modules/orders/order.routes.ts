import { Router, type Request } from 'express';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  authenticate,
  getPrincipal,
  optionalAuthenticate,
  requireActorType,
  type TokenVerifier,
} from '@ryh/auth';
import { AppError, parse } from '@ryh/http';
import type { CommerceSchema } from '../../db/schema';
import type { PaymentProviders } from '../../payments/providers';
import { idempotencyKeyOf, withIdempotency } from '../../shared/idempotency';
import type { PaymentSyncService } from '../payments/payment-sync.service';
import type { ProductService } from '../products/product.service';
import { loadOwnOrder, type OrderAccess } from './order-view';
import {
  checkoutSchema,
  installmentParamsSchema,
  orderListSchema,
  orderParamsSchema,
  quoteSchema,
  receiptParamsSchema,
  receiptQuerySchema,
} from './order.schemas';
import type { Buyer, OrderService } from './order.service';
import type { CreditService } from '../credits/credit.service';
import { CURRENCIES } from '../../db/schema';
import { buildReceipt, renderReceiptHtml } from './receipt';
import { z } from 'zod';

export interface MemberRoutesDeps {
  db: NodePgDatabase<CommerceSchema>;
  verifier: TokenVerifier;
  orders: OrderService;
  products: ProductService;
  providers: PaymentProviders;
  sync: PaymentSyncService;
  credits?: CreditService | undefined;
}

const catalogQuery = z.object({
  currency: z.enum(CURRENCIES).optional(),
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
  credits,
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
  const anyone = optionalAuthenticate(verifier);

  /** Members by their token; guests by X-Order-Token (from guest checkout). */
  const accessOf = (req: Request): OrderAccess => {
    if (req.auth && req.auth.type !== 'client') {
      throw new AppError(403, 'forbidden', 'Staff use the admin endpoints', undefined);
    }
    const guestToken = req.header('x-order-token')?.trim();
    return { userId: req.auth?.id, guestToken: guestToken || undefined };
  };

  /**
   * GET /v1/checkout/config — what the app needs before paying: Stripe's publishable key (for
   * the embedded form) and the currencies on offer.
   */
  router.get('/v1/checkout/config', (_req, res) => {
    res.json({
      stripePublishableKey: providers.stripePublishableKey,
      currencies: providers.currencies(),
    });
  });

  /**
   * GET /v1/checkout/quote — the price before paying: currency and provider for the country,
   * "Pay in full" or "3 payments of $549", and (signed in) credits taken off the first payment.
   */
  router.get('/v1/checkout/quote', anyone, async (req, res) => {
    const query = parse(quoteSchema, req.query);
    const userId = req.auth?.type === 'client' ? req.auth.id : null;
    res.json(
      await orders.preview(userId, {
        currency: query.currency,
        country: query.country,
        installments: query.installments,
        useCredit: query.useCredit,
        items: [{ productId: query.productId }],
      }),
    );
  });

  /** GET /v1/credits — "Your credits": what the member can put toward other products. */
  router.get('/v1/credits', ...member, async (req, res) => {
    res.json({ credits: (await credits?.listForUser(getPrincipal(req).id)) ?? [] });
  });

  /**
   * POST /v1/checkout — creates the order and returns the provider's checkout link. Signed-in
   * members pay as themselves; guests send `guest: { fullName, email, phone }` and get a token
   * to follow the order. Their account is created after payment (identity).
   */
  router.post('/v1/checkout', anyone, async (req, res) => {
    const principal = req.auth;
    if (principal && principal.type !== 'client') {
      throw new AppError(403, 'forbidden', 'Staff use the admin endpoints', undefined);
    }
    const input = parse(checkoutSchema, req.body);
    let buyer: Buyer;
    if (principal) {
      if (!principal.email) {
        // Tokens from before commerce existed carry no email; a refresh fixes it.
        throw new AppError(401, 'token_outdated', 'Please sign in again to continue', undefined);
      }
      buyer = { id: principal.id, email: principal.email, fullName: principal.name };
    } else {
      if (!input.guest) {
        throw new AppError(
          400,
          'guest_details_required',
          'Sign in, or tell us your name, email and mobile',
          [{ field: 'guest', message: 'Required when not signed in' }],
        );
      }
      buyer = { id: null, ...input.guest };
    }
    const { guest: _guest, ...order } = input;
    const response = await withIdempotency(
      db,
      {
        scope: principal ? `checkout:${principal.id}` : `checkout:guest:${buyer.email}`,
        key: idempotencyKeyOf(req),
        body: input,
      },
      async () => {
        const result = await orders.checkout(buyer, order);
        const { guestToken, ...rest } = result;
        return { status: 201, body: guestToken ? { ...rest, guestToken } : rest };
      },
    );
    res.status(response.status).json(response.body);
  });

  /** GET /v1/orders — "My orders", newest first. */
  router.get('/v1/orders', ...member, async (req, res) => {
    res.json(await orders.list(getPrincipal(req).id, parse(orderListSchema, req.query)));
  });

  router.get('/v1/orders/:id', anyone, async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await orders.get(accessOf(req), id));
  });

  /** POST /v1/orders/:id/sync — back from checkout: ask the provider now, don't wait. */
  router.post('/v1/orders/:id/sync', anyone, async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    const access = accessOf(req);
    await loadOwnOrder(db, id, access);
    await sync.syncOrder(id);
    res.json(await orders.get(access, id));
  });

  /** POST /v1/orders/:id/installments/:number/pay — "Pay now" (or "Retry" after a decline). */
  router.post('/v1/orders/:id/installments/:number/pay', anyone, async (req, res) => {
    const { id, number } = parse(installmentParamsSchema, req.params);
    const access = accessOf(req);
    const response = await withIdempotency(
      db,
      {
        scope: `pay:${access.userId ?? `order:${id}`}`,
        key: idempotencyKeyOf(req),
        body: { id, number },
      },
      async () => ({
        status: 200,
        body: { payment: await orders.payInstallment(access, id, number) },
      }),
    );
    res.status(response.status).json(response.body);
  });

  /** POST /v1/orders/:id/cancel — abandon an order that was never paid. */
  router.post('/v1/orders/:id/cancel', anyone, async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await orders.cancelUnpaid(accessOf(req), id));
  });

  /** GET /v1/orders/:id/payments/:paymentId/receipt — JSON, or `?format=html` to print. */
  router.get('/v1/orders/:id/payments/:paymentId/receipt', anyone, async (req, res) => {
    const { id, paymentId } = parse(receiptParamsSchema, req.params);
    const { format } = parse(receiptQuerySchema, req.query);
    const receipt = buildReceipt(await loadOwnOrder(db, id, accessOf(req)), paymentId);
    if (format === 'html') res.type('html').send(renderReceiptHtml(receipt));
    else res.json(receipt);
  });

  return router;
}
