import { Controller, Get, Inject, VERSION_NEUTRAL } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  type HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { Public } from '@ryh/auth';

import { DEPENDENCY_CHECKS, type DependencyCheck } from './dependency-check';

const CHECK_TIMEOUT_MS = 1_000;

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return Promise.race([
    promise,
    new Promise<void>((_, reject) =>
      setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms).unref(),
    ),
  ]);
}

// Version-neutral: probes stay at /health/* even when services enable URI versioning.
// Public: Kubernetes probes carry no token. They expose no data beyond up/down.
@Public()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    @Inject(DEPENDENCY_CHECKS) private readonly checks: DependencyCheck[],
  ) {}

  /** Liveness: the process is up and the event loop responds. Never checks dependencies,
   *  so a database outage does not make Kubernetes restart every pod. */
  @Get('live')
  @HealthCheck()
  live() {
    return this.health.check([]);
  }

  /** Readiness: every dependency answers. Kubernetes stops routing traffic while this fails. */
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check(this.checks.map((dep) => () => this.run(dep)));
  }

  private async run(dep: DependencyCheck): Promise<HealthIndicatorResult> {
    const indicator = this.indicators.check(dep.name);
    try {
      await withTimeout(dep.check(), CHECK_TIMEOUT_MS);
      return indicator.up();
    } catch (error) {
      return indicator.down({ reason: error instanceof Error ? error.message : 'unavailable' });
    }
  }
}
