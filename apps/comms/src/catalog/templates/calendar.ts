/**
 * A calendar invite (.ics) for an email attachment: "Add to calendar" works in Google, Apple and
 * Outlook. Times are in UTC, so every calendar shows them in its own zone.
 */
export interface CalendarEvent {
  uid: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  location?: string;
  /** Bumped on every change (reschedule), so calendars replace the old one. */
  sequence?: number;
  cancelled?: boolean;
}

const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const escape = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Lines over 75 octets are folded, as the format requires. */
const fold = (line: string) => {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = ` ${rest.slice(74)}`;
  }
  out.push(rest);
  return out.join('\r\n');
};

export function calendarInvite(event: CalendarEvent): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Reclaim Your Health//Consultations//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${event.cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${event.uid}@reclaimyourhealth`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(new Date(event.startsAt).toISOString())}`,
    `DTEND:${stamp(new Date(event.endsAt).toISOString())}`,
    `SEQUENCE:${event.sequence ?? 0}`,
    `SUMMARY:${escape(event.title)}`,
    `DESCRIPTION:${escape(event.description)}`,
    ...(event.location ? [`LOCATION:${escape(event.location)}`] : []),
    `STATUS:${event.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT30M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escape(event.title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

export const calendarAttachment = (event: CalendarEvent) => ({
  filename: event.cancelled ? 'cancelled.ics' : 'consultation.ics',
  contentType: 'text/calendar; charset=utf-8',
  contentBase64: Buffer.from(calendarInvite(event), 'utf8').toString('base64'),
});

/** "Tue, Nov 24 · 10:30 AM WAT" in the member's zone. */
export function formatVisitTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  const zone = isZone(timeZone) ? timeZone : 'America/New_York';
  const day = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(date);
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
    timeZoneName: 'short',
  }).format(date);
  return `${day} · ${time}`;
}

function isZone(value: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
