import type { Logger } from '@ryh/logger';
import type { AssessmentService } from '../assessment/assessment.service';

/** Background housekeeping, every JOBS_INTERVAL_MS (hourly by default). */
export class ConsultationJobs {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly assessments: AssessmentService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
  ) {}

  start() {
    this.timer = setInterval(() => {
      this.running ??= this.runOnce()
        .catch((err: unknown) => this.logger.error({ err }, 'Consultation jobs failed'))
        .finally(() => (this.running = undefined));
    }, this.intervalMs);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    await this.running;
  }

  async runOnce(now = new Date()) {
    const result = await this.assessments.cleanUp(now);
    if (result.deletedGuestAssessments + result.emptiedEvents > 0) {
      this.logger.info(result, 'Consultation clean-up ran');
    }
    return result;
  }
}
