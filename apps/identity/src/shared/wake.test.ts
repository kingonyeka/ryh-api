import { silentLogger } from '@ryh/testing';
import { createWaker } from './wake';

describe('createWaker', () => {
  it('pings every URL at most once per interval, and ignores failures', async () => {
    const calls: string[] = [];
    const fetchFn = ((url: string) => {
      calls.push(url);
      return url.includes('down')
        ? Promise.reject(new Error('down'))
        : Promise.resolve(new Response('ok'));
    }) as unknown as typeof fetch;
    const logger = silentLogger();
    const warn = jest.spyOn(logger, 'warn');
    const wake = createWaker(
      ['https://comms.test/health/live', 'https://down.test/health/live'],
      logger,
      {
        minIntervalMs: 50,
        fetchFn,
      },
    );

    wake();
    wake(); // too soon: skipped
    expect(calls).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(warn).toHaveBeenCalledTimes(1);
    wake();
    expect(calls).toHaveLength(4);
  });

  it('does nothing without URLs', () => {
    expect(() => createWaker([], silentLogger())()).not.toThrow();
  });
});
