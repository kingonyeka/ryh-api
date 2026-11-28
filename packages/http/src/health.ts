import { Router } from 'express';

/** A readiness check, e.g. () => db.execute(sql`select 1`). Throw or reject to fail. */
export type HealthCheck = () => Promise<unknown>;

/**
 * GET /health/live  → the process is up (used by Docker/Kubernetes to restart it).
 * GET /health/ready → every dependency answers (used to decide whether to send traffic).
 */
export function healthRouter(checks: Record<string, HealthCheck> = {}): Router {
  const router = Router();

  router.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/health/ready', async (_req, res) => {
    const entries = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          await check();
          return [name, 'ok'] as const;
        } catch {
          return [name, 'down'] as const;
        }
      }),
    );
    const results = Object.fromEntries(entries);
    const healthy = entries.every(([, state]) => state === 'ok');
    res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'down', checks: results });
  });

  return router;
}
