import { AppError } from '@ryh/http';

/** A class's video room. */
export interface Room {
  id: string;
  name: string;
  url: string;
}

export interface RoomRequest {
  name: string;
  opensAt: Date;
  closesAt: Date;
  maxParticipants: number;
}

export interface TokenRequest {
  roomName: string;
  /** Dr. Dieter: can mute and remove people; starts the recording and the transcript. */
  host: boolean;
  userName: string;
  userId: string;
  expiresAt: Date;
}

/** A finished cloud recording. */
export interface Recording {
  id: string;
  durationSeconds: number;
}

/** Live classes: Daily.co (the same account as consultations), or a pretend one locally. */
export interface ClassRooms {
  readonly name: 'daily' | 'fake';
  createRoom(request: RoomRequest): Promise<Room>;
  createToken(request: TokenRequest): Promise<string>;
  /** The class recording, once Daily has finished it (the longest, if there are several). */
  finishedRecording(roomName: string): Promise<Recording | null>;
  /** A link to download the recording (expires in a few hours: enough for Vimeo to fetch). */
  recordingLink(recordingId: string): Promise<string>;
  /** The class transcript as "Speaker: words" lines, or null if there is none (yet). */
  transcript(roomId: string): Promise<string | null>;
}

export class ClassRoomError extends AppError {
  constructor(message: string) {
    super(502, 'class_video_unavailable', "We couldn't open the class. Please try again.");
    this.cause = message;
  }
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/**
 * WebVTT → "Speaker: words" lines (no timings), joining a speaker's lines in a row. The same
 * as consultation's, for the transcript under each replay.
 */
export function vttToText(vtt: string): string {
  const out: { speaker: string; text: string }[] = [];
  for (const block of vtt.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block
      .split('\n')
      .filter((l) => l.trim() && !/^WEBVTT/.test(l) && !/^NOTE/.test(l));
    if (!lines.some((l) => /-->/.test(l))) continue;
    for (const line of lines.filter((l) => !/-->/.test(l) && !/^\d+$/.test(l.trim()))) {
      const voice = /^<v(?:\.[^ >]*)? ([^>]+)>(.*?)(?:<\/v>)?$/.exec(line.trim());
      const named = /^([^:]{1,40}):\s+(.*)$/.exec(line.trim());
      const speaker = voice?.[1] ?? named?.[1] ?? '';
      const words = (voice?.[2] ?? named?.[2] ?? line).replace(/<[^>]+>/g, '').trim();
      if (!words) continue;
      const last = out[out.length - 1];
      if (last && last.speaker === speaker) last.text += ` ${words}`;
      else out.push({ speaker, text: words });
    }
  }
  return out.map((l) => (l.speaker ? `${l.speaker}: ${l.text}` : l.text)).join('\n');
}

/**
 * Daily.co REST API: one private room per class, open from shortly before it starts until
 * after it ends. Dr. Dieter's token starts the cloud recording and the transcript as he joins,
 * so every class is recorded without anyone pressing a button.
 */
export class DailyClassRooms implements ClassRooms {
  readonly name = 'daily' as const;

  constructor(
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly api = 'https://api.daily.co/v1',
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.api}${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new ClassRoomError(`Daily unreachable: ${String(err)}`);
    }
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as T & { error?: string; info?: string };
    if (!res.ok)
      throw new ClassRoomError(`Daily ${res.status}: ${json.error ?? ''} ${json.info ?? ''}`);
    return json;
  }

  async createRoom(request: RoomRequest): Promise<Room> {
    try {
      const room = await this.call<Room>('POST', '/rooms', {
        name: request.name,
        privacy: 'private',
        properties: {
          nbf: seconds(request.opensAt),
          exp: seconds(request.closesAt),
          eject_at_room_exp: true,
          max_participants: request.maxParticipants,
          enable_chat: true,
          enable_prejoin_ui: true,
          enable_hand_raising: true,
          enable_recording: 'cloud',
          enable_transcription_storage: true,
        },
      });
      return { id: room.id, name: room.name, url: room.url };
    } catch (err) {
      // Made already (a retry after a timeout): use it.
      if (err instanceof ClassRoomError && /already exists/i.test(String(err.cause))) {
        const room = await this.call<Room>('GET', `/rooms/${encodeURIComponent(request.name)}`);
        return { id: room.id, name: room.name, url: room.url };
      }
      throw err;
    }
  }

  async createToken(request: TokenRequest): Promise<string> {
    const { token } = await this.call<{ token: string }>('POST', '/meeting-tokens', {
      properties: {
        room_name: request.roomName,
        is_owner: request.host,
        user_name: request.userName.slice(0, 60),
        user_id: request.userId.slice(0, 36),
        exp: seconds(request.expiresAt),
        eject_at_token_exp: true,
        ...(request.host
          ? {
              enable_recording: 'cloud',
              start_cloud_recording: true,
              auto_start_transcription: true,
            }
          : {}),
      },
    });
    return token;
  }

  async finishedRecording(roomName: string): Promise<Recording | null> {
    const { data = [] } = await this.call<{
      data?: { id: string; status: string; duration?: number }[];
    }>('GET', `/recordings?room_name=${encodeURIComponent(roomName)}&limit=20`);
    const finished = data
      .filter((r) => r.status === 'finished')
      .sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0];
    return finished
      ? { id: finished.id, durationSeconds: Math.round(finished.duration ?? 0) }
      : null;
  }

  async recordingLink(recordingId: string): Promise<string> {
    const access = await this.call<{ download_link?: string }>(
      'GET',
      `/recordings/${encodeURIComponent(recordingId)}/access-link?valid_for_secs=43200`,
    );
    if (!access.download_link) throw new ClassRoomError('Daily returned no recording link');
    return access.download_link;
  }

  async transcript(roomId: string): Promise<string | null> {
    const { data = [] } = await this.call<{
      data?: { transcriptId: string; status: string }[];
    }>('GET', `/transcript?roomId=${encodeURIComponent(roomId)}&limit=10`);
    const done = data.find((t) => t.status === 't_finished' || t.status === 'finished');
    if (!done) return null;
    const access = await this.call<{ link?: string; download_link?: string }>(
      'GET',
      `/transcript/${encodeURIComponent(done.transcriptId)}/access-link`,
    );
    const link = access.link ?? access.download_link;
    if (!link) return null;
    const res = await this.fetchFn(link, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new ClassRoomError(`Transcript download ${res.status}`);
    return vttToText(await res.text());
  }
}

/** Local and tests: no video; a page names the room, and every class "is recorded". */
export class FakeClassRooms implements ClassRooms {
  readonly name = 'fake' as const;
  readonly rooms = new Map<string, RoomRequest>();
  readonly tokens: TokenRequest[] = [];
  /** Tests: false = Daily hasn't finished the recording yet. */
  recordingsReady = true;

  constructor(private readonly publicApiUrl: string) {}

  createRoom(request: RoomRequest): Promise<Room> {
    this.rooms.set(request.name, request);
    return Promise.resolve({
      id: `fake-${request.name}`,
      name: request.name,
      url: `${this.publicApiUrl}/v1/coaching/dev-room/${request.name}`,
    });
  }

  createToken(request: TokenRequest): Promise<string> {
    this.tokens.push(request);
    return Promise.resolve(`fake-token-${this.tokens.length}`);
  }

  finishedRecording(roomName: string): Promise<Recording | null> {
    const room = this.rooms.get(roomName);
    if (!room || !this.recordingsReady) return Promise.resolve(null);
    return Promise.resolve({ id: `rec-${roomName}`, durationSeconds: 3600 });
  }

  recordingLink(recordingId: string): Promise<string> {
    return Promise.resolve(`${this.publicApiUrl}/v1/coaching/dev-recording/${recordingId}.mp4`);
  }

  transcript(): Promise<string | null> {
    return Promise.resolve(
      this.recordingsReady
        ? 'Dr. Dieter: Welcome back, everyone.\nTolu: My cravings peak around 9 pm.'
        : null,
    );
  }
}
