import type { Express } from 'express';
import type { TokenVerifier } from '@ryh/auth';
import type { Database } from '@ryh/db';
import {
  cors,
  createBaseApp,
  errorHandler,
  healthRouter,
  notFoundHandler,
  requireGatewaySecret,
} from '@ryh/http';
import type { Logger } from '@ryh/logger';
import type { CommerceSchema } from './db/schema';
import { adminRouter } from './modules/admin/admin.routes';
import { AdminOrdersService } from './modules/admin/admin-orders.service';
import { fakeCheckoutRouter } from './modules/dev/fake-checkout.routes';
import { CommerceEventHandler } from './modules/events/event-handler';
import { CommerceJobs } from './modules/jobs/jobs';
import { memberRouter } from './modules/orders/order.routes';
import { OrderService } from './modules/orders/order.service';
import { PaymentProcessor } from './modules/payments/payment-processor';
import { PaymentSyncService } from './modules/payments/payment-sync.service';
import { webhookRouter } from './modules/payments/webhook.routes';
import { ProductService } from './modules/products/product.service';
import { CreditService } from './modules/credits/credit.service';
import type { PaymentProviders } from './payments/providers';

export interface AppSettings {
  corsOrigins: readonly string[];
  corsViaGateway?: boolean;
  gatewaySecret?: string | undefined;
  appUrl: string;
  checkoutExpiryMinutes: number;
  installmentIntervalDays: number;
  installmentReminderDays: number;
  installmentGraceDays: number;
  jobsIntervalMs: number;
  /** How long a credit lasts (default 90 days). */
  creditValidDays?: number | undefined;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<CommerceSchema>, 'db' | 'ping'>;
  verifier: TokenVerifier;
  providers: PaymentProviders;
  settings: AppSettings;
}

/** Every commerce object, wired once (used by the HTTP app, the jobs and the tests). */
export function createServices({
  logger,
  database,
  providers,
  settings,
}: Omit<AppDependencies, 'verifier'>) {
  const { db } = database;
  const credits = new CreditService(db, { validDays: settings.creditValidDays ?? 90 });
  const processor = new PaymentProcessor(
    db,
    logger,
    { installmentIntervalDays: settings.installmentIntervalDays },
    credits,
  );
  const sync = new PaymentSyncService(db, providers, processor, logger);
  const orders = new OrderService(db, providers, processor, logger, credits, {
    appUrl: settings.appUrl,
    checkoutExpiryMinutes: settings.checkoutExpiryMinutes,
  });
  const products = new ProductService(db);
  const adminOrders = new AdminOrdersService(db, providers, processor, sync, logger);
  const jobs = new CommerceJobs(
    db,
    sync,
    processor,
    logger,
    {
      intervalMs: settings.jobsIntervalMs,
      reminderDays: settings.installmentReminderDays,
      graceDays: settings.installmentGraceDays,
    },
    credits,
  );
  const events = new CommerceEventHandler(db, logger, credits, adminOrders);
  return { processor, sync, orders, products, adminOrders, jobs, events, credits };
}

/** Builds the commerce HTTP app. Kept apart from main.ts so tests can create it directly. */
export function createApp(deps: AppDependencies, services = createServices(deps)): Express {
  const { logger, database, verifier, providers, settings } = deps;
  const { db } = database;
  const app = createBaseApp({ logger });
  if (!settings.corsViaGateway) app.use(cors({ allowedOrigins: settings.corsOrigins }));
  if (settings.gatewaySecret) {
    app.use(requireGatewaySecret({ secret: settings.gatewaySecret, exemptPaths: ['/health'] }));
  }

  app.use(healthRouter({ database: () => database.ping() }));
  app.use(webhookRouter(services.sync));
  const fake = providers.fake;
  if (fake) app.use(fakeCheckoutRouter(db, fake, services.sync, settings.appUrl));
  app.use(
    memberRouter({
      db,
      verifier,
      orders: services.orders,
      products: services.products,
      providers,
      credits: services.credits,
      sync: services.sync,
    }),
  );
  app.use(
    adminRouter({
      db,
      verifier,
      orders: services.adminOrders,
      products: services.products,
      credits: services.credits,
    }),
  );

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
