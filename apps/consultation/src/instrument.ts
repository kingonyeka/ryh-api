/**
 * Monitoring: traces, metrics and logs (Grafana), errors (Sentry) and product events (PostHog).
 * main.ts imports this first, so Express, pg and pino are instrumented as they load.
 * Each part runs only when its settings are present (see docs/observability.md).
 */
import { startObservability } from '@ryh/observability';

startObservability({ service: 'consultation' });
