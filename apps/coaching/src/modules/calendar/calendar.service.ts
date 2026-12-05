import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { notFound } from '@ryh/http';
import {
  assignments,
  calendarFeeds,
  cohorts,
  cohortSessions,
  enrolments,
  quizzes,
} from '../../db/schema';
import { type Ctx } from '../../shared/context';
import { endsAt, weekDates, weeklyClasses } from '../../shared/timeline';
import { calendarFeed, type FeedEvent } from './ics';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const version = (date: Date) => Math.floor(date.getTime() / 1000) % 2_147_483_647;

/**
 * "Add all 12 classes to your calendar": a private subscription link. Calendars refresh it,
 * so moved classes, assignment due dates and quiz deadlines stay up to date.
 */
export class CalendarService {
  constructor(private readonly ctx: Ctx) {}

  /** A new secret link (the old one stops working), with Google and Outlook shortcuts. */
  async link(userId: string) {
    const token = randomBytes(24).toString('base64url');
    await this.ctx.db
      .insert(calendarFeeds)
      .values({ userId, tokenHash: hash(token) })
      .onConflictDoUpdate({
        target: calendarFeeds.userId,
        set: { tokenHash: hash(token), createdAt: this.ctx.now() },
      });
    const url = `${this.ctx.settings.publicApiUrl}/v1/coaching/calendar/${token}.ics`;
    const webcalUrl = url.replace(/^https?:/, 'webcal:');
    return {
      url,
      webcalUrl,
      /** "Google Calendar" */
      googleUrl: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl)}`,
      /** "Outlook" */
      outlookUrl: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=${encodeURIComponent('Reclaim coaching')}`,
      /** "Apple Calendar" opens webcalUrl. */
    };
  }

  async feed(token: string) {
    const row = await this.ctx.db.query.calendarFeeds.findFirst({
      where: eq(calendarFeeds.tokenHash, hash(token)),
    });
    if (!row) throw notFound('Calendar not found', 'calendar_not_found');
    const mine = await this.ctx.db
      .select({ e: enrolments, c: cohorts })
      .from(enrolments)
      .innerJoin(cohorts, eq(cohorts.id, enrolments.cohortId))
      .where(
        and(eq(enrolments.userId, row.userId), inArray(enrolments.status, ['active', 'paused'])),
      );
    const events: FeedEvent[] = [];
    for (const { c } of mine) {
      const sessions = await this.ctx.db
        .select()
        .from(cohortSessions)
        .where(eq(cohortSessions.cohortId, c.id));
      const [assignmentRows, quizRows] = await Promise.all([
        this.ctx.db.select().from(assignments).where(eq(assignments.programId, c.programId)),
        this.ctx.db.select().from(quizzes).where(eq(quizzes.programId, c.programId)),
      ]);
      const link = `${this.ctx.settings.appUrl}/learn/coaching`;
      for (const s of sessions) {
        events.push({
          uid: `coaching-class-${s.id}`,
          title:
            s.week === 0 ? `Welcome call · ${c.name}` : `Live class · Week ${s.week}: ${s.title}`,
          description: `Group video call with Dr. Dieter. Join from 10 minutes before: ${link}`,
          startsAt: s.startsAt,
          endsAt: endsAt(s),
          sequence: version(s.updatedAt),
          cancelled: Boolean(s.cancelledAt),
        });
      }
      const classes = weeklyClasses(sessions);
      classes.forEach((s, i) => {
        if (s.cancelledAt) return;
        const dates = weekDates(s, classes[i - 1], c.timeZone);
        const assignment = assignmentRows.find((a) => a.week === s.week);
        if (assignment) {
          events.push({
            uid: `coaching-assignment-${c.id}-${s.week}`,
            title: `Assignment due · ${assignment.title}`,
            description: `Week ${s.week} assignment. Late is fine: just mention why. ${link}`,
            startsAt: new Date(dates.assignmentDueAt.getTime() - 15 * 60_000),
            endsAt: dates.assignmentDueAt,
            sequence: version(s.updatedAt),
            cancelled: false,
          });
        }
        if (quizRows.some((q) => q.week === s.week)) {
          events.push({
            uid: `coaching-quiz-${c.id}-${s.week}`,
            title: `Quiz closes · Week ${s.week} check-in`,
            description: `5 questions, about 4 minutes. ${link}`,
            startsAt: new Date(dates.quizClosesAt.getTime() - 15 * 60_000),
            endsAt: dates.quizClosesAt,
            sequence: version(s.updatedAt),
            cancelled: false,
          });
        }
      });
    }
    return calendarFeed(events, this.ctx.now());
  }
}
