import { once } from 'node:events';
import { createLogger } from '@ryh/logger';
import { createBaseApp } from './app';
import { startServer } from './server';

const logger = createLogger({ service: 'test', level: 'silent' });

describe('startServer', () => {
  it('closes dependencies and exits cleanly on SIGTERM', async () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const onShutdown = jest.fn().mockResolvedValue(undefined);

    const server = startServer({ app: createBaseApp({ logger }), port: 0, logger, onShutdown });
    await once(server, 'listening');

    process.emit('SIGTERM');
    await once(server, 'close');
    await new Promise((resolve) => setImmediate(resolve));

    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    exit.mockRestore();
  });

  it('exits with 1 when closing a dependency fails', async () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const onShutdown = jest.fn().mockRejectedValue(new Error('db close failed'));

    const server = startServer({ app: createBaseApp({ logger }), port: 0, logger, onShutdown });
    await once(server, 'listening');

    process.emit('SIGINT');
    await once(server, 'close');
    await new Promise((resolve) => setImmediate(resolve));

    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });
});
