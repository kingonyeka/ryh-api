/**
 * Dates in a time zone without a date library. Classes are set in Eastern Time: "Tuesdays at
 * 7:00 PM ET" must stay 7:00 PM when clocks change, so weekly dates are worked out in local
 * time and then turned into instants.
 */

interface LocalParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 Sunday … 6 Saturday
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The wall-clock parts of an instant in a time zone. */
export function localParts(date: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: WEEKDAYS.indexOf(get('weekday')),
  };
}

/** The instant when the clock in `timeZone` shows this date and time. */
export function zonedTime(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  // Start from UTC, then correct by the zone's offset (twice, for the day clocks change).
  let guess = wanted;
  for (let i = 0; i < 2; i += 1) {
    const p = localParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wanted - shown;
  }
  return new Date(guess);
}

/** The same local time, `days` later (keeps 7:00 PM across a clock change). */
export function addLocalDays(date: Date, days: number, timeZone: string): Date {
  const p = localParts(date, timeZone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return zonedTime(
    timeZone,
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    p.hour,
    p.minute,
  );
}

/** 23:59 local time on the day `days` after `date` (assignment due dates). */
export function endOfLocalDay(date: Date, days: number, timeZone: string): Date {
  const p = localParts(date, timeZone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return zonedTime(
    timeZone,
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    23,
    59,
  );
}

/** "2027-01-11" in the zone where `date` falls. */
export function localDate(date: Date, timeZone: string): string {
  const p = localParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Short name of the zone at that date, e.g. "EST" or "EDT" → we show "ET" for US Eastern. */
export function zoneLabel(timeZone: string): string {
  if (timeZone === 'America/New_York') return 'ET';
  if (timeZone === 'America/Chicago') return 'CT';
  if (timeZone === 'America/Denver') return 'MT';
  if (timeZone === 'America/Los_Angeles') return 'PT';
  return timeZone;
}

/** "Tuesdays · 7:00 PM ET" for the class times. */
export function scheduleLabel(firstClass: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(firstClass);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(firstClass);
  return `${day}s · ${time} ${zoneLabel(timeZone)}`;
}

/** US seasons by the month a cohort starts: winter (Dec–Feb), spring, summer, fall. */
export function seasonOf(startsOn: string): 'winter' | 'spring' | 'summer' | 'fall' {
  const month = Number(startsOn.slice(5, 7));
  if (month === 12 || month <= 2) return 'winter';
  if (month <= 5) return 'spring';
  if (month <= 8) return 'summer';
  return 'fall';
}

/** "January cohort". */
export function cohortName(startsOn: string): string {
  const month = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(
    new Date(`${startsOn}T12:00:00Z`),
  );
  return `${month} cohort`;
}
