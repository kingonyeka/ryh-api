import { createServer, type Server } from 'node:http';
import type { Express } from 'express';
import type { Logger } from '@ryh/logger';

export interface StartOptions {
  app: Express;
  port: number;
  logger: Logger;
  /** Close database pools, message bus connections, etc. Runs after HTTP stops accepting. */
  onShutdown?: () => Promise<void>;
  /** Force-exit if shutdown takes longer than this. Kubernetes waits 30 s by default. */
  shutdownTimeoutMs?: number;
}

/**
 * Starts the HTTP server and shuts down cleanly on SIGTERM/SIGINT: stop taking new requests,
 * let in-flight ones finish, close dependencies, then exit.
 */
export function startServer({
  app,
  port,
  logger,
  onShutdown,
  shutdownTimeoutMs = 25_000,
}: StartOptions): Server {
  const server = createServer(app);
  server.keepAliveTimeout = 65_000; // longer than the load balancer's idle timeout
  server.headersTimeout = 66_000;

  server.listen(port, () => logger.info({ port }, 'HTTP server listening'));

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');

    const timer = setTimeout(() => {
      logger.error('Shutdown timed out, forcing exit');
      process.exit(1);
    }, shutdownTimeoutMs);
    timer.unref();

    server.close((closeErr) => {
      void (async () => {
        try {
          await onShutdown?.();
          logger.info('Shutdown complete');
          process.exit(closeErr ? 1 : 0);
        } catch (err) {
          logger.error({ err }, 'Error during shutdown');
          process.exit(1);
        }
      })();
    });
    server.closeIdleConnections();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}
