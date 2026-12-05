import { and, count, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { conflict, notFound } from '@ryh/http';
import {
  attendance,
  cohorts,
  cohortSessions,
  enrolments,
  programs,
  replayProgress,
  type Cohort,
  type CohortSession,
} from '../../db/schema';
import { type Ctx } from '../../shared/context';
import { CoachingEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { endsAt, joinableUntil, sessionState } from '../../shared/timeline';
import { fileView, storeFile, STAFF_KINDS } from '../../storage/private-files';
import type { EnrolmentService } from '../enrolments/enrolment.service';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Replays stay available this long after the program's last class ("12 months"). */
export const REPLAY_DAYS = 365;
/** Give up waiting for Daily's recording after this. */
const RECORDING_WAIT_HOURS = 24;

/** Replay finished = watched to 90%. */
const WATCHED_SHARE = 0.9;

/**
 * Live group classes: the lobby, joining (members and Dr. Dieter), ratings, reminders, and
 * the recording's way to a replay (Daily → video service → Vimeo).
 */
export class ClassService {
  constructor(
    private readonly ctx: Ctx,
    private readonly enrolments: EnrolmentService,
  ) {}

  private state(session: CohortSession, cohort: Cohort) {
    return sessionState(
      session,
      this.ctx.now(),
      cohort.timeZone,
      this.ctx.settings.joinMinutesBefore,
    );
  }

  /** A class as members see it. */
  view(session: CohortSession, cohort: Cohort) {
    return {
      id: session.id,
      week: session.week,
      title: session.title,
      startsAt: session.startsAt,
      endsAt: endsAt(session),
      minutes: session.minutes,
      state: this.state(session, cohort),
      joinOpensAt: new Date(
        session.startsAt.getTime() - this.ctx.settings.joinMinutesBefore * MINUTE,
      ),
      cancelled: Boolean(session.cancelledAt),
      replay: {
        status: session.replayStatus,
        ready: session.replayStatus === 'ready',
        durationSeconds: session.replayDurationSeconds,
        thumbnailUrl: session.replayThumbnailUrl,
      },
    };
  }

  private async program(cohort: Cohort) {
    return (await this.ctx.db.query.programs.findFirst({
      where: eq(programs.id, cohort.programId),
    }))!;
  }

  /** The lobby: what the class is, who's teaching, how many classmates are in. */
  async lobby(sessionId: string, userId: string) {
    const { session, cohort } = await this.enrolments.forSession(sessionId, userId);
    const program = await this.program(cohort);
    const [joined] = await this.ctx.db
      .select({ n: count() })
      .from(attendance)
      .where(eq(attendance.sessionId, session.id));
    const [members] = await this.ctx.db
      .select({ n: count() })
      .from(enrolments)
      .where(and(eq(enrolments.cohortId, cohort.id), eq(enrolments.status, 'active')));
    const mine = await this.ctx.db.query.attendance.findFirst({
      where: and(eq(attendance.sessionId, session.id), eq(attendance.userId, userId)),
    });
    return {
      ...this.view(session, cohort),
      programTitle: program.title,
      cohortName: cohort.name,
      timeZone: cohort.timeZone,
      coach: { name: program.coachName, title: program.coachTitle },
      classmates: { joined: joined?.n ?? 0, members: members?.n ?? 0 },
      you: { attended: Boolean(mine), rating: mine?.rating ?? null },
      recorded: true,
    };
  }

  /** The class's Daily room, made the first time someone joins. */
  private async room(session: CohortSession) {
    if (session.roomName && session.roomUrl)
      return { name: session.roomName, url: session.roomUrl };
    const room = await this.ctx.rooms.createRoom({
      // The start time is in the name: a moved class gets a new room with the new hours.
      name: `ryh-class-${session.id}-${Math.floor(session.startsAt.getTime() / 1000).toString(36)}`,
      opensAt: new Date(
        session.startsAt.getTime() - (this.ctx.settings.joinMinutesBefore + 20) * MINUTE,
      ),
      closesAt: new Date(session.startsAt.getTime() + (session.minutes + 90) * MINUTE),
      maxParticipants: this.ctx.settings.maxParticipants,
    });
    // Two people joining at once: the first to save wins; Daily returns the same room anyway.
    await this.ctx.db
      .update(cohortSessions)
      .set({ roomName: room.name, roomUrl: room.url, roomId: room.id })
      .where(and(eq(cohortSessions.id, session.id), isNull(cohortSessions.roomName)));
    return { name: room.name, url: room.url };
  }

  /** "Join class": a meeting token for this member, from 10 minutes before until the end. */
  async join(sessionId: string, userId: string, name: string | undefined) {
    const { session, enrolment, cohort } = await this.enrolments.forSession(sessionId, userId);
    const state = this.state(session, cohort);
    if (state === 'cancelled') throw conflict('This class was cancelled', 'class_cancelled');
    if (state === 'ended') throw conflict('This class has ended. Watch the replay.', 'class_over');
    if (state !== 'joinable' && state !== 'live') {
      throw conflict(
        `You can join from ${this.ctx.settings.joinMinutesBefore} minutes before the class`,
        'class_not_open',
      );
    }
    const room = await this.room(session);
    const token = await this.ctx.rooms.createToken({
      roomName: room.name,
      host: false,
      userName: name?.trim() || enrolment.displayName || 'Member',
      userId,
      expiresAt: joinableUntil(session),
    });
    await this.ctx.db
      .insert(attendance)
      .values({ sessionId: session.id, userId, firstJoinedAt: this.ctx.now() })
      .onConflictDoUpdate({
        target: [attendance.sessionId, attendance.userId],
        set: { joins: sql`${attendance.joins} + 1` },
      });
    return { roomUrl: room.url, token, expiresAt: joinableUntil(session) };
  }

  /** "How useful was tonight's class?" (1–5), after joining. */
  async rate(sessionId: string, userId: string, rating: number) {
    await this.enrolments.forSession(sessionId, userId);
    const rows = await this.ctx.db
      .update(attendance)
      .set({ rating, ratedAt: this.ctx.now() })
      .where(and(eq(attendance.sessionId, sessionId), eq(attendance.userId, userId)))
      .returning();
    if (rows.length === 0) throw conflict('Join the class before rating it', 'not_attended');
    return { rating };
  }

  // ── replays (members) ──────────────────────────────────────────────────────────────────

  private async replayAvailable(session: CohortSession) {
    if (session.replayStatus !== 'ready' || !session.replayPlayerUrl) {
      throw conflict('The replay is not ready yet', 'replay_not_ready');
    }
    const [last] = await this.ctx.db
      .select({ at: sql<Date>`max(${cohortSessions.startsAt})` })
      .from(cohortSessions)
      .where(eq(cohortSessions.cohortId, session.cohortId));
    const until = new Date(new Date(last!.at).getTime() + REPLAY_DAYS * 24 * HOUR);
    if (this.ctx.now() > until)
      throw conflict('Replays were available for 12 months', 'replay_expired');
    return until;
  }

  /** "Watch replay": the private Vimeo player, where they left off, and the slides. */
  async playReplay(sessionId: string, userId: string) {
    const { session } = await this.enrolments.forSession(sessionId, userId);
    const availableUntil = await this.replayAvailable(session);
    const progress = await this.ctx.db.query.replayProgress.findFirst({
      where: and(eq(replayProgress.sessionId, session.id), eq(replayProgress.userId, userId)),
    });
    return {
      sessionId: session.id,
      title: session.title,
      week: session.week,
      playerUrl: session.replayPlayerUrl,
      durationSeconds: session.replayDurationSeconds,
      positionSeconds: progress?.completedAt ? 0 : (progress?.positionSeconds ?? 0),
      slides: session.slides ? await fileView(this.ctx.files, session.slides) : null,
      transcriptAvailable: Boolean(session.transcript),
      availableUntil,
    };
  }

  async saveReplayProgress(sessionId: string, userId: string, positionSeconds: number) {
    const { session } = await this.enrolments.forSession(sessionId, userId);
    await this.replayAvailable(session);
    const duration = session.replayDurationSeconds ?? 0;
    const done = duration > 0 && positionSeconds >= duration * WATCHED_SHARE;
    const now = this.ctx.now();
    await this.ctx.db
      .insert(replayProgress)
      .values({ sessionId, userId, positionSeconds, completedAt: done ? now : null })
      .onConflictDoUpdate({
        target: [replayProgress.sessionId, replayProgress.userId],
        set: {
          positionSeconds,
          // Once watched, it stays watched.
          completedAt: sql`coalesce(${replayProgress.completedAt}, ${done ? now : null}::timestamptz)`,
        },
      });
    return { positionSeconds, watched: done };
  }

  async transcript(sessionId: string, userId: string) {
    const { session } = await this.enrolments.forSession(sessionId, userId);
    await this.replayAvailable(session);
    if (!session.transcript) throw notFound('No transcript for this class', 'transcript_not_found');
    return { sessionId: session.id, title: session.title, text: session.transcript };
  }

  // ── staff ────────────────────────────────────────────────────────────────────────────────

  private async session(id: string) {
    const [session] = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.id, id));
    if (!session) throw notFound('Class not found', 'class_not_found');
    const cohort = (await this.ctx.db.query.cohorts.findFirst({
      where: eq(cohorts.id, session.cohortId),
    }))!;
    return { session, cohort };
  }

  /** Dr. Dieter joins as host: his token starts the recording and the transcript. */
  async hostJoin(sessionId: string, staffId: string, name: string | undefined) {
    const { session, cohort } = await this.session(sessionId);
    const state = this.state(session, cohort);
    if (state === 'cancelled') throw conflict('This class was cancelled', 'class_cancelled');
    if (session.endedAt) throw conflict('This class has ended', 'class_over');
    // The host may come in early to set up (from 30 minutes before).
    if (session.startsAt.getTime() - this.ctx.now().getTime() > 30 * MINUTE) {
      throw conflict('You can open the class from 30 minutes before', 'class_not_open');
    }
    const room = await this.room(session);
    const program = await this.program(cohort);
    const token = await this.ctx.rooms.createToken({
      roomName: room.name,
      host: true,
      userName: name?.trim() || program.coachName,
      userId: staffId,
      expiresAt: new Date(session.startsAt.getTime() + (session.minutes + 90) * MINUTE),
    });
    return { roomUrl: room.url, token };
  }

  /** "End class": members can't join any more, and the replay is fetched soon after. */
  async end(sessionId: string) {
    const { session } = await this.session(sessionId);
    if (session.cancelledAt) throw conflict('This class was cancelled', 'class_cancelled');
    if (session.endedAt) return session;
    const now = this.ctx.now();
    if (now < session.startsAt) throw conflict("This class hasn't started", 'class_not_started');
    const [row] = await this.ctx.db
      .update(cohortSessions)
      .set({ endedAt: now })
      .where(eq(cohortSessions.id, sessionId))
      .returning();
    return row!;
  }

  async attendanceList(sessionId: string) {
    const { session, cohort } = await this.session(sessionId);
    const members = await this.ctx.db
      .select()
      .from(enrolments)
      .where(
        and(eq(enrolments.cohortId, cohort.id), inArray(enrolments.status, ['active', 'paused'])),
      );
    const came = await this.ctx.db
      .select()
      .from(attendance)
      .where(eq(attendance.sessionId, session.id));
    const ratings = came.map((a) => a.rating).filter((r): r is number => r !== null);
    return {
      session: this.view(session, cohort),
      attended: came.length,
      members: members.length,
      averageRating: ratings.length
        ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10
        : null,
      people: members.map((m) => {
        const a = came.find((c) => c.userId === m.userId);
        return {
          enrolmentId: m.id,
          userId: m.userId,
          displayName: m.displayName,
          attended: Boolean(a),
          firstJoinedAt: a?.firstJoinedAt ?? null,
          rating: a?.rating ?? null,
        };
      }),
    };
  }

  async setSlides(sessionId: string, upload: { buffer: Buffer; originalname: string }) {
    const { session } = await this.session(sessionId);
    const file = await storeFile(this.ctx.files, `slides/${session.cohortId}`, upload, STAFF_KINDS);
    await this.ctx.db
      .update(cohortSessions)
      .set({ slides: file })
      .where(eq(cohortSessions.id, sessionId));
    if (session.slides) await this.ctx.files.delete(session.slides.key).catch(() => undefined);
    return fileView(this.ctx.files, file);
  }

  /** "Check for the recording now" (the job does this every few minutes). */
  async checkReplay(sessionId: string) {
    const { session } = await this.session(sessionId);
    await this.fetchRecording(session);
    const after = await this.session(sessionId);
    return this.view(after.session, after.cohort);
  }

  // ── jobs ─────────────────────────────────────────────────────────────────────────────────

  /** Reminders: the day before (24 h) and an hour before, one event per active member. */
  async sendReminders() {
    const now = this.ctx.now();
    const due = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(
        and(
          isNull(cohortSessions.cancelledAt),
          gt(cohortSessions.startsAt, now),
          lte(cohortSessions.startsAt, new Date(now.getTime() + 24 * HOUR)),
          or(isNull(cohortSessions.remindedDayAt), isNull(cohortSessions.remindedHourAt)),
        ),
      );
    let sent = 0;
    for (const session of due) {
      const minutesLeft = (session.startsAt.getTime() - now.getTime()) / MINUTE;
      const when = minutesLeft <= 60 ? 'hour' : 'day';
      if (when === 'day' && session.remindedDayAt) continue;
      if (when === 'hour' && session.remindedHourAt) continue;
      await this.ctx.db.transaction(async (tx) => {
        // Claim it, so two instances never remind twice.
        const claimed = await tx
          .update(cohortSessions)
          .set(
            when === 'day'
              ? { remindedDayAt: now }
              : { remindedHourAt: now, remindedDayAt: session.remindedDayAt ?? now },
          )
          .where(
            and(
              eq(cohortSessions.id, session.id),
              when === 'day'
                ? isNull(cohortSessions.remindedDayAt)
                : isNull(cohortSessions.remindedHourAt),
            ),
          )
          .returning();
        if (claimed.length === 0) return;
        const cohort = (await tx.query.cohorts.findFirst({
          where: eq(cohorts.id, session.cohortId),
        }))!;
        const members = await tx
          .select()
          .from(enrolments)
          .where(
            and(
              eq(enrolments.cohortId, cohort.id),
              eq(enrolments.status, 'active'),
              isNotNull(enrolments.userId),
            ),
          );
        for (const member of members) {
          await enqueueEvent(tx, CoachingEvents.classReminder, {
            when,
            userId: member.userId,
            sessionId: session.id,
            cohortId: cohort.id,
            week: session.week,
            title: session.title,
            startsAt: session.startsAt.toISOString(),
            minutes: session.minutes,
            timeZone: cohort.timeZone,
          });
          sent += 1;
        }
      });
    }
    return sent;
  }

  /**
   * After a class: ask Daily for the recording; when it's there, hand a download link to the
   * video service (coaching.replay.recorded.v1), which puts it on Vimeo. Gives up after 24 h.
   */
  async fetchRecordings() {
    const now = this.ctx.now();
    const waiting = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(
        and(
          eq(cohortSessions.replayStatus, 'waiting'),
          isNull(cohortSessions.cancelledAt),
          lt(cohortSessions.startsAt, now),
        ),
      );
    let sent = 0;
    for (const session of waiting) {
      if (endsAt(session) > now && !session.endedAt) continue;
      try {
        if (await this.fetchRecording(session)) sent += 1;
      } catch (err) {
        this.ctx.logger.warn({ err, sessionId: session.id }, 'Could not fetch the class recording');
      }
    }
    // Transcripts can come a little after the recording.
    const noTranscript = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(
        and(
          inArray(cohortSessions.replayStatus, ['processing', 'ready']),
          isNull(cohortSessions.transcript),
          isNotNull(cohortSessions.roomId),
          gt(cohortSessions.startsAt, new Date(now.getTime() - 3 * 24 * HOUR)),
        ),
      );
    for (const session of noTranscript) {
      try {
        const text = await this.ctx.rooms.transcript(session.roomId!);
        if (text)
          await this.ctx.db
            .update(cohortSessions)
            .set({ transcript: text })
            .where(eq(cohortSessions.id, session.id));
      } catch (err) {
        this.ctx.logger.warn(
          { err, sessionId: session.id },
          'Could not fetch the class transcript',
        );
      }
    }
    return sent;
  }

  private async fetchRecording(session: CohortSession) {
    if (session.replayStatus !== 'waiting') return false;
    const now = this.ctx.now();
    const tooLate = endsAt(session).getTime() + RECORDING_WAIT_HOURS * HOUR < now.getTime();
    const recording = session.roomName
      ? await this.ctx.rooms.finishedRecording(session.roomName)
      : null;
    if (!recording) {
      await this.ctx.db
        .update(cohortSessions)
        .set({
          replayChecks: session.replayChecks + 1,
          // Nobody joined, or nothing was recorded: no replay.
          ...(tooLate || !session.roomName ? { replayStatus: 'none' as const } : {}),
        })
        .where(eq(cohortSessions.id, session.id));
      return false;
    }
    const downloadUrl = await this.ctx.rooms.recordingLink(recording.id);
    await this.ctx.db.transaction(async (tx: Db) => {
      const claimed = await tx
        .update(cohortSessions)
        .set({ replayStatus: 'processing', replayChecks: session.replayChecks + 1 })
        .where(and(eq(cohortSessions.id, session.id), eq(cohortSessions.replayStatus, 'waiting')))
        .returning();
      if (claimed.length === 0) return;
      const cohort = (await tx.query.cohorts.findFirst({
        where: eq(cohorts.id, session.cohortId),
      }))!;
      await enqueueEvent(tx, CoachingEvents.replayRecorded, {
        sessionId: session.id,
        cohortId: session.cohortId,
        week: session.week,
        title: `${cohort.name} · Week ${session.week} · ${session.title}`,
        downloadUrl,
        durationSeconds: recording.durationSeconds,
      });
    });
    if (session.roomId) {
      const text = await this.ctx.rooms.transcript(session.roomId).catch(() => null);
      if (text)
        await this.ctx.db
          .update(cohortSessions)
          .set({ transcript: text })
          .where(eq(cohortSessions.id, session.id));
    }
    return true;
  }

  /** video.replay.ready / failed (from the video service). */
  async replayFromVideo(
    tx: Db,
    ready: boolean,
    payload: {
      sessionId: string;
      videoId?: string;
      playerUrl?: string | null;
      durationSeconds?: number | null;
      thumbnailUrl?: string | null;
    },
  ) {
    const rows = await tx
      .update(cohortSessions)
      .set(
        ready
          ? {
              replayStatus: 'ready',
              replayVideoId: payload.videoId ?? null,
              replayPlayerUrl: payload.playerUrl ?? null,
              replayDurationSeconds: payload.durationSeconds ?? null,
              replayThumbnailUrl: payload.thumbnailUrl ?? null,
              replayReadyAt: this.ctx.now(),
            }
          : { replayStatus: 'failed' },
      )
      .where(eq(cohortSessions.id, payload.sessionId))
      .returning();
    return rows.length > 0;
  }

  /** Sessions of these cohorts, for the overview and the calendar feed. */
  sessionsOf(cohortIds: string[]) {
    if (cohortIds.length === 0) return Promise.resolve([] as CohortSession[]);
    return this.ctx.db
      .select()
      .from(cohortSessions)
      .where(inArray(cohortSessions.cohortId, cohortIds));
  }
}
