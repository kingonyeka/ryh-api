import type { Logger } from '@ryh/logger';
import type { ClassService } from '../classes/class.service';
import type { WaitlistService } from '../waitlist/waitlist.service';

/** Every JOBS_INTERVAL_MS: class reminders, recordings → replays, and waitlist openings. */
export class CoachingJobs {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly classes: ClassService,
    private readonly waitlist: WaitlistService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
  ) {}

  start() {
    this.timer = setInterval(() => {
      this.running ??= this.runOnce().finally(() => (this.running = undefined));
    }, this.intervalMs);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    await this.running;
  }

  /** One job failing doesn't stop the others. */
  private async step(name: string, job: () => Promise<number>) {
    try {
      return await job();
    } catch (err) {
      this.logger.error({ err, job: name }, 'Coaching job failed');
      return 0;
    }
  }

  async runOnce() {
    const reminders = await this.step('reminders', () => this.classes.sendReminders());
    const recordings = await this.step('recordings', () => this.classes.fetchRecordings());
    const waitlist = await this.step('waitlist', () => this.waitlist.notifyOpenings());
    if (reminders + recordings + waitlist > 0) {
      this.logger.info({ reminders, recordings, waitlist }, 'Coaching jobs ran');
    }
    return { reminders, recordings, waitlist };
  }
}
