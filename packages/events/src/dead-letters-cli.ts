/* eslint-disable no-console -- a command-line tool: its output is the point */
import { connect } from 'amqplib';
import {
  discardDeadLetters,
  listDeadLetters,
  replayDeadLetters,
  type DeadLetterChannel,
} from './dead-letters';

/** Every service's queue. */
export const SERVICE_QUEUES = [
  'identity.events',
  'comms.events',
  'commerce.events',
  'consultation.events',
  'video.events',
  'coaching.events',
] as const;

export const USAGE = `Dead-letter queues: events a service gave up on.

  pnpm events:dead list                      how many are waiting, per service
  pnpm events:dead list <queue>              what they are (ID, type, attempts, last error)
  pnpm events:dead replay <queue>            send them all back for another 5 tries
  pnpm events:dead replay <queue> <id> ...   only these events
  pnpm events:dead discard <queue> <id> ...  delete these for good

<queue> is a service's queue: ${SERVICE_QUEUES.join(', ')}.
Uses RABBITMQ_URL from .env, or from the environment.`;

export interface CliIo {
  out: (line: string) => void;
  channel: () => Promise<{ channel: DeadLetterChannel; close: () => Promise<void> }>;
}

/** Runs one command. Returns the exit code. */
export async function runDeadLetterCli(args: readonly string[], io: CliIo): Promise<number> {
  const [command, queue, ...ids] = args;
  if (!command || !['list', 'replay', 'discard'].includes(command)) {
    io.out(USAGE);
    return command ? 1 : 0;
  }
  if (queue && !(SERVICE_QUEUES as readonly string[]).includes(queue)) {
    io.out(`Unknown queue "${queue}". Use one of: ${SERVICE_QUEUES.join(', ')}`);
    return 1;
  }
  if (command !== 'list' && !queue) {
    io.out(`Say which queue, e.g. pnpm events:dead ${command} comms.events`);
    return 1;
  }
  if (command === 'discard' && ids.length === 0) {
    io.out('Say which events to discard (their IDs, from "list").');
    return 1;
  }

  const { channel, close } = await io.channel();
  try {
    if (command === 'list' && !queue) {
      for (const name of SERVICE_QUEUES) {
        const { waiting } = await listDeadLetters(channel, name, 0);
        io.out(`${`${name}.dead`.padEnd(26)} ${waiting}`);
      }
      return 0;
    }
    if (command === 'list') {
      const summary = await listDeadLetters(channel, queue!);
      io.out(`${summary.queue}: ${summary.waiting} waiting`);
      for (const letter of summary.messages) {
        io.out(
          [
            letter.id ?? '(no id)',
            letter.type ?? '(not an event)',
            `attempts ${letter.attempts}`,
            letter.occurredAt ?? '',
            letter.lastError ? `— ${letter.lastError}` : '',
          ]
            .filter(Boolean)
            .join('  '),
        );
      }
      if (summary.waiting > summary.messages.length) {
        io.out(`… and ${summary.waiting - summary.messages.length} more`);
      }
      return 0;
    }
    if (command === 'replay') {
      const count = await replayDeadLetters(channel, queue!, ids.length > 0 ? ids : undefined);
      io.out(`Replayed ${count} event(s) to ${queue}.`);
      return 0;
    }
    const count = await discardDeadLetters(channel, queue!, ids);
    io.out(`Discarded ${count} event(s) from ${queue}.dead.`);
    return 0;
  } finally {
    await close();
  }
}

/* istanbul ignore next -- the real connection; runDeadLetterCli is tested with a fake */
async function openChannel() {
  const url = process.env.RABBITMQ_URL;
  if (!url) throw new Error('RABBITMQ_URL is not set');
  const connection = await connect(url);
  const channel = await connection.createConfirmChannel();
  return {
    channel: channel as unknown as DeadLetterChannel,
    close: async () => {
      await channel.close();
      await connection.close();
    },
  };
}

/* istanbul ignore next */
if (require.main === module) {
  runDeadLetterCli(process.argv.slice(2), {
    out: (line) => console.log(line),
    channel: openChannel,
  })
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      console.error(String(err));
      process.exit(1);
    });
}
