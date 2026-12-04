import type { Logger } from '@ryh/logger';
import type { AssessmentService } from '../assessment/assessment.service';
import type { BookingService } from '../booking/booking.service';
import type { VisitService } from '../visits/visit.service';
import type { ReportService } from '../reports/report.service';

/** Background housekeeping, every JOBS_INTERVAL_MS: expire holds, clean up guest data. */
export class ConsultationJobs {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly assessments: AssessmentService,
    private readonly bookings: BookingService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly visits?: VisitService,
    private readonly reports?: ReportService,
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
    const expiredHolds = await this.bookings.expireHolds(now);
    const reminders = (await this.visits?.sendReminders(now)) ?? 0;
    const closedVisits = (await this.visits?.closeOld(now)) ?? 0;
    const drafted = (await this.reports?.runPendingDrafts(now)) ?? 0;
    const purgedTranscripts = (await this.reports?.purgeTranscripts(now)) ?? 0;
    const result = {
      ...(await this.assessments.cleanUp(now)),
      expiredHolds,
      reminders,
      closedVisits,
      drafted,
      purgedTranscripts,
    };
    if (
      result.deletedGuestAssessments +
        result.emptiedEvents +
        expiredHolds +
        reminders +
        closedVisits +
        drafted +
        purgedTranscripts >
      0
    ) {
      this.logger.info(result, 'Consultation clean-up ran');
    }
    return result;
  }
}
