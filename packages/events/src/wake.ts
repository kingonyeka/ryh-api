import type { Logger } from '@ryh/logger';

/**
 * Pings other services' health checks, at most once a minute. Render's free services sleep after
 * 15 minutes without HTTP traffic, and a sleeping comms can't read RabbitMQ, so services that
 * publish events (identity, commerce) wake it (the events wait safely in RabbitMQ meanwhile). Harmless anywhere
 * else; on paid hosting WAKE_URLS is simply left empty.
 */
export function createWaker(
  urls: readonly string[],
  logger: Logger,
  {
    minIntervalMs = 60_000,
    fetchFn = fetch,
  }: { minIntervalMs?: number; fetchFn?: typeof fetch } = {},
): () => void {
  let lastWake = 0;
  return () => {
    if (urls.length === 0 || Date.now() - lastWake < minIntervalMs) return;
    lastWake = Date.now();
    for (const url of urls) {
      fetchFn(url, { signal: AbortSignal.timeout(60_000) }).catch((err: unknown) =>
        logger.warn({ err, url }, 'Could not wake a service'),
      );
    }
  };
}
