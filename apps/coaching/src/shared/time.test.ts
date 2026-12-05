import {
  addLocalDays,
  cohortName,
  localDate,
  scheduleLabel,
  seasonOf,
  zoneLabel,
  zonedTime,
} from './time';

describe('time zones', () => {
  it('labels US zones and leaves others as they are', () => {
    expect(
      [
        'America/New_York',
        'America/Chicago',
        'America/Denver',
        'America/Los_Angeles',
        'Europe/London',
      ].map(zoneLabel),
    ).toEqual(['ET', 'CT', 'MT', 'PT', 'Europe/London']);
    expect(scheduleLabel(new Date('2027-01-13T01:00:00Z'), 'America/Chicago')).toBe(
      'Tuesdays · 7:00 PM CT',
    );
  });

  it('keeps the local time across clock changes', () => {
    const start = zonedTime('America/New_York', 2027, 3, 9, 19);
    expect(start.toISOString()).toBe('2027-03-10T00:00:00.000Z');
    expect(addLocalDays(start, 7, 'America/New_York').toISOString()).toBe(
      '2027-03-16T23:00:00.000Z',
    );
    expect(localDate(new Date('2027-03-10T00:00:00Z'), 'America/New_York')).toBe('2027-03-09');
    // Back in November.
    expect(
      addLocalDays(
        zonedTime('America/New_York', 2027, 10, 26, 19),
        14,
        'America/New_York',
      ).toISOString(),
    ).toBe('2027-11-10T00:00:00.000Z');
  });

  it('names seasons and cohorts', () => {
    expect(
      ['2027-01-11', '2027-04-05', '2027-07-05', '2027-10-04', '2027-12-06'].map(seasonOf),
    ).toEqual(['winter', 'spring', 'summer', 'fall', 'winter']);
    expect(cohortName('2027-10-04')).toBe('October cohort');
  });
});
