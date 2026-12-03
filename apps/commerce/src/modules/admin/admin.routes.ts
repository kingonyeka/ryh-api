import { Router, type RequestHandler } from 'express';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  authenticate,
  getPrincipal,
  requireActorType,
  requirePermission,
  type TokenVerifier,
} from '@ryh/auth';
import { parse } from '@ryh/http';
import type { CommerceSchema } from '../../db/schema';
import { idempotencyKeyOf, withIdempotency } from '../../shared/idempotency';
import { orderParamsSchema } from '../orders/order.schemas';
import type { ProductService } from '../products/product.service';
import {
  adminOrderListSchema,
  cancelSchema,
  createProductSchema,
  priceParamsSchema,
  refundSchema,
  setPriceSchema,
  updateProductSchema,
} from './admin.schemas';
import type { AdminOrdersService } from './admin-orders.service';

/** /v1/admin/orders and /v1/admin/products: staff only, with the permission on each route. */
export function adminRouter(deps: {
  db: NodePgDatabase<CommerceSchema>;
  verifier: TokenVerifier;
  orders: AdminOrdersService;
  products: ProductService;
}): Router {
  const { db, verifier, orders, products } = deps;
  const router = Router();
  for (const path of ['/v1/admin/orders', '/v1/admin/products']) {
    router.use(path, authenticate(verifier), requireActorType('staff'));
  }
  const can = (permission: string): RequestHandler => requirePermission(permission);

  // ── Orders ──
  router.get('/v1/admin/orders', can('orders:read'), async (req, res) => {
    res.json(await orders.list(parse(adminOrderListSchema, req.query)));
  });

  /** GET /v1/admin/orders/summary — order counts and money in/out, per currency and status. */
  router.get('/v1/admin/orders/summary', can('orders:read'), async (_req, res) => {
    res.json(await orders.summary());
  });

  router.get('/v1/admin/orders/:id', can('orders:read'), async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await orders.get(id));
  });

  router.post('/v1/admin/orders/:id/sync', can('orders:read'), async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await orders.sync(id));
  });

  /** POST /v1/admin/orders/:id/refunds — refund all or part of a payment. Idempotency-Key. */
  router.post('/v1/admin/orders/:id/refunds', can('orders:refund'), async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    const input = parse(refundSchema, req.body);
    const staffId = getPrincipal(req).id;
    const response = await withIdempotency(
      db,
      { scope: `refund:${id}`, key: idempotencyKeyOf(req), body: input },
      async () => ({ status: 201, body: await orders.refund(staffId, id, input) }),
    );
    res.status(response.status).json(response.body);
  });

  router.post('/v1/admin/orders/:id/cancel', can('orders:refund'), async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    const { reason } = parse(cancelSchema, req.body);
    res.json(await orders.cancel(id, reason));
  });

  // ── Products ──
  router.get('/v1/admin/products', can('products:manage'), async (_req, res) => {
    res.json({ products: await products.listAll() });
  });

  router.post('/v1/admin/products', can('products:manage'), async (req, res) => {
    res.status(201).json(await products.create(parse(createProductSchema, req.body)));
  });

  router.get('/v1/admin/products/:id', can('products:manage'), async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await products.get(id));
  });

  router.patch('/v1/admin/products/:id', can('products:manage'), async (req, res) => {
    const { id } = parse(orderParamsSchema, req.params);
    res.json(await products.update(id, parse(updateProductSchema, req.body)));
  });

  /** PUT /v1/admin/products/:id/prices/:currency — set the price (past orders keep theirs). */
  router.put(
    '/v1/admin/products/:id/prices/:currency',
    can('products:manage'),
    async (req, res) => {
      const { id, currency } = parse(priceParamsSchema, req.params);
      res.json(await products.setPrice(id, currency, parse(setPriceSchema, req.body)));
    },
  );

  /** DELETE /v1/admin/products/:id/prices/:currency — stop selling in that currency. */
  router.delete(
    '/v1/admin/products/:id/prices/:currency',
    can('products:manage'),
    async (req, res) => {
      const { id, currency } = parse(priceParamsSchema, req.params);
      res.json(await products.setPrice(id, currency, null));
    },
  );

  return router;
}
