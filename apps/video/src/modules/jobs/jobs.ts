import type { Logger } from '@ryh/logger';
import type { AdminVideoService } from '../admin/admin.service';

/** Every JOBS_INTERVAL_MS: ask Vimeo about videos still processing. */
export class VideoJobs {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly admin: AdminVideoService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
  ) {}

  start() {
    this.timer = setInterval(() => {
      this.running ??= this.runOnce()
        .catch((err: unknown) => this.logger.error({ err }, 'Video jobs failed'))
        .finally(() => (this.running = undefined));
    }, this.intervalMs);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    await this.running;
  }

  async runOnce() {
    const processed = await this.admin.syncProcessing();
    if (processed > 0) this.logger.info({ processed }, 'Video jobs ran');
    return { processed };
  }
}
