import type { CohortSession } from '../db/schema';
import { endOfLocalDay, localDate } from './time';

const MINUTE = 60_000;

/** Grace after the planned end, if Dr. Dieter runs over and doesn't press "End class". */
export const OVERRUN_MINUTES = 30;

/** When the class ends: when Dr. Dieter ended it, or its planned end. */
export const endsAt = (s: Pick<CohortSession, 'startsAt' | 'minutes' | 'endedAt'>) =>
  s.endedAt ?? new Date(s.startsAt.getTime() + s.minutes * MINUTE);

/** Members can join until this (the planned end plus a grace period, or the actual end). */
export const joinableUntil = (s: Pick<CohortSession, 'startsAt' | 'minutes' | 'endedAt'>) =>
  s.endedAt ?? new Date(s.startsAt.getTime() + (s.minutes + OVERRUN_MINUTES) * MINUTE);

export type SessionState = 'upcoming' | 'today' | 'joinable' | 'live' | 'ended' | 'cancelled';

/**
 * upcoming · today ("Tonight") · joinable (the lobby is open) · live · ended · cancelled.
 */
export function sessionState(
  s: Pick<CohortSession, 'startsAt' | 'minutes' | 'endedAt' | 'cancelledAt'>,
  now: Date,
  timeZone: string,
  joinMinutesBefore: number,
): SessionState {
  if (s.cancelledAt) return 'cancelled';
  if (now >= joinableUntil(s) || (s.endedAt && now >= s.endedAt)) return 'ended';
  if (now >= s.startsAt) return 'live';
  if (now.getTime() >= s.startsAt.getTime() - joinMinutesBefore * MINUTE) return 'joinable';
  if (localDate(now, timeZone) === localDate(s.startsAt, timeZone)) return 'today';
  return 'upcoming';
}

/** A week's dates, worked out from its live class. */
export interface WeekDates {
  /** When the week's lessons and resources open (week 1: straight away). */
  contentOpensAt: Date | null;
  /** The assignment and the quiz open right after the class. */
  opensAt: Date;
  /** Assignment due: the Sunday after a Tuesday class (5 days later, 11:59 PM). */
  assignmentDueAt: Date;
  /** Quiz "closes" (shown as the target): 3 days after the class, 11:59 PM. */
  quizClosesAt: Date;
}

export function weekDates(
  session: Pick<CohortSession, 'startsAt' | 'minutes' | 'endedAt'>,
  previous: Pick<CohortSession, 'startsAt' | 'minutes' | 'endedAt'> | undefined,
  timeZone: string,
): WeekDates {
  return {
    contentOpensAt: previous ? endsAt(previous) : null,
    opensAt: endsAt(session),
    assignmentDueAt: endOfLocalDay(session.startsAt, 5, timeZone),
    quizClosesAt: endOfLocalDay(session.startsAt, 3, timeZone),
  };
}

/** Week 1–12 classes in order (the welcome call, week 0, is separate). */
export const weeklyClasses = <T extends Pick<CohortSession, 'week'>>(sessions: T[]) =>
  sessions.filter((s) => s.week >= 1).sort((a, b) => a.week - b.week);

/** The week the cohort is in: the latest class that has started (week 1 before the start). */
export function currentWeek(
  sessions: Pick<CohortSession, 'week' | 'startsAt'>[],
  now: Date,
): number {
  const started = weeklyClasses(sessions).filter((s) => s.startsAt <= now);
  return started.length ? started[started.length - 1]!.week : 1;
}

/** Share of the program's time gone by (0–100), from the first class to the end of the last. */
export function programProgress(
  sessions: Pick<CohortSession, 'week' | 'startsAt' | 'minutes' | 'endedAt'>[],
  now: Date,
): number {
  const classes = weeklyClasses(sessions);
  const first = classes[0];
  const last = classes[classes.length - 1];
  if (!first || !last) return 0;
  const start = first.startsAt.getTime();
  const end = endsAt(last).getTime();
  if (now.getTime() <= start) return 0;
  if (now.getTime() >= end) return 100;
  return Math.round(((now.getTime() - start) / (end - start)) * 100);
}

/** First name and last initial: "Tolu A." (what classmates see). */
export function shortName(full: string | null | undefined): string {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Member';
  const [first, ...rest] = parts;
  const last = rest[rest.length - 1];
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first!;
}

export function initials(full: string | null | undefined): string {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (
    (parts[0]![0] ?? '') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')
  ).toUpperCase();
}
