import type { QuietHours } from '@ryh/events';

const toMinutes = (hhmm: string) => {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

/** Minutes past midnight right now in a time zone (falls back to UTC for an unknown zone). */
export function localMinutes(now: Date, timeZone: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/**
 * When a message may be sent: now, or at the end of the member's quiet hours if it's
 * currently quiet for them (e.g. 21:00–07:00 in their own time zone).
 */
export function sendTimeAfterQuietHours(
  quiet: QuietHours,
  timeZone: string,
  now = new Date(),
): Date {
  if (!quiet.enabled) return now;
  const start = toMinutes(quiet.start);
  const end = toMinutes(quiet.end);
  if (start === end) return now;
  const current = localMinutes(now, timeZone);
  const inQuiet =
    start < end ? current >= start && current < end : current >= start || current < end;
  if (!inQuiet) return now;
  const wait = (end - current + 24 * 60) % (24 * 60);
  return new Date(now.getTime() + wait * 60_000);
}
