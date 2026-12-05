import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { programs, type CoachingSchema, type Program } from '../db/schema';
import type { ClassRooms } from '../modules/classes/rooms';
import type { PrivateFiles } from '../storage/private-files';

export interface CoachingSettings {
  /** "Join opens 10 min before". */
  joinMinutesBefore: number;
  maxParticipants: number;
  /** The client app, for links. */
  appUrl: string;
  /** The gateway, for the calendar feed's address. */
  publicApiUrl: string;
}

/** What every coaching service gets. `now` is injectable so tests can move time. */
export interface Ctx {
  db: NodePgDatabase<CoachingSchema>;
  logger: Logger;
  files: PrivateFiles;
  rooms: ClassRooms;
  settings: CoachingSettings;
  now: () => Date;
}

/** The program (there is one: the 12-Week Metabolic Reset). */
export const PROGRAM_SLUG = '12-week-reset';

export async function loadProgram(ctx: {
  db: Pick<NodePgDatabase<CoachingSchema>, 'query'>;
}): Promise<Program> {
  const program = await ctx.db.query.programs.findFirst({ where: eq(programs.slug, PROGRAM_SLUG) });
  if (!program) throw notFound('The coaching program is not set up', 'program_not_found');
  return program;
}
