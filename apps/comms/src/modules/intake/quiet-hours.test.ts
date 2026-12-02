import { localMinutes, sendTimeAfterQuietHours } from './quiet-hours';

const quiet = { enabled: true, start: '21:00', end: '07:00' };
// 2026-12-02 03:00 UTC = 22:00 the day before in New York (UTC-5).
const lateEvening = new Date('2026-12-02T03:00:00Z');

describe('quiet hours', () => {
  it('reads the local time in a time zone', () => {
    expect(localMinutes(lateEvening, 'America/New_York')).toBe(22 * 60);
    expect(localMinutes(lateEvening, 'Not/AZone')).toBe(3 * 60);
  });

  it('holds messages until quiet hours end, in the member’s own time', () => {
    expect(sendTimeAfterQuietHours(quiet, 'America/New_York', lateEvening).toISOString()).toBe(
      '2026-12-02T12:00:00.000Z', // 07:00 in New York
    );
    // 04:00 in Lagos is also quiet; 07:00 Lagos = 06:00 UTC.
    expect(sendTimeAfterQuietHours(quiet, 'Africa/Lagos', lateEvening).toISOString()).toBe(
      '2026-12-02T06:00:00.000Z',
    );
  });

  it('sends now outside quiet hours, when switched off, or for a daytime window', () => {
    const noon = new Date('2026-12-02T17:00:00Z'); // 12:00 New York
    expect(sendTimeAfterQuietHours(quiet, 'America/New_York', noon)).toBe(noon);
    expect(
      sendTimeAfterQuietHours({ ...quiet, enabled: false }, 'America/New_York', lateEvening),
    ).toBe(lateEvening);
    expect(
      sendTimeAfterQuietHours({ enabled: true, start: '09:00', end: '09:00' }, 'UTC', noon),
    ).toBe(noon);
    const lunch = { enabled: true, start: '11:00', end: '13:00' };
    expect(sendTimeAfterQuietHours(lunch, 'America/New_York', noon).toISOString()).toBe(
      '2026-12-02T18:00:00.000Z',
    );
  });
});
