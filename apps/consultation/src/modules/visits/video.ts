import { randomBytes } from 'node:crypto';
import { AppError } from '@ryh/http';

/** A video room for one visit. */
export interface Room {
  name: string;
  url: string;
}

export interface RoomRequest {
  /** Our name for it, unique per booking (and per time: a reschedule makes a new one). */
  name: string;
  /** Nobody can join before this… */
  opensAt: Date;
  /** …or after this; anyone still in is removed. */
  closesAt: Date;
}

export interface TokenRequest {
  roomName: string;
  /** Dr. Dieter (owner: can record and remove people) or the member. */
  owner: boolean;
  userName: string;
  userId: string;
  expiresAt: Date;
}

/** The video provider: Daily.co in production, a pretend one locally and in tests. */
export interface VideoRooms {
  readonly name: 'daily' | 'fake';
  createRoom(request: RoomRequest): Promise<Room>;
  /** A meeting token: the only way into a private room. */
  createToken(request: TokenRequest): Promise<string>;
  /** After a reschedule or cancel (best effort: rooms expire anyway). */
  deleteRoom(name: string): Promise<void>;
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

export class VideoProviderError extends AppError {
  constructor(message: string) {
    super(502, 'video_provider_unavailable', "We couldn't open the video call. Please try again.");
    this.cause = message;
  }
}

/**
 * Daily.co REST API (https://docs.daily.co/reference/rest-api): private rooms that open and close
 * around the visit, and meeting tokens per person. Cloud recording and transcript storage are
 * switched on for the room; only the owner token (Dr. Dieter) can start them. Members never get
 * the recordings.
 */
export class DailyRooms implements VideoRooms {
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
      throw new VideoProviderError(`Daily unreachable: ${String(err)}`);
    }
    const text = await res.text();
    const json = text ? (JSON.parse(text) as T & { error?: string; info?: string }) : ({} as T);
    if (!res.ok) {
      const { error, info } = json as { error?: string; info?: string };
      const failure = new VideoProviderError(`Daily ${res.status}: ${error ?? ''} ${info ?? ''}`);
      (failure as VideoProviderError & { status: number; info?: string }).status = res.status;
      (failure as VideoProviderError & { info?: string | undefined }).info = info;
      throw failure;
    }
    return json;
  }

  async createRoom(request: RoomRequest): Promise<Room> {
    try {
      const room = await this.call<{ name: string; url: string }>('POST', '/rooms', {
        name: request.name,
        privacy: 'private',
        properties: {
          nbf: seconds(request.opensAt),
          exp: seconds(request.closesAt),
          eject_at_room_exp: true,
          max_participants: 4,
          enable_chat: true,
          enable_prejoin_ui: true,
          enable_recording: 'cloud',
          enable_transcription_storage: true,
        },
      });
      return { name: room.name, url: room.url };
    } catch (err) {
      // Made already (a retry after a timeout): use it.
      if (err instanceof VideoProviderError && /already exists/i.test(String(err.cause))) {
        const room = await this.call<{ name: string; url: string }>(
          'GET',
          `/rooms/${encodeURIComponent(request.name)}`,
        );
        return { name: room.name, url: room.url };
      }
      throw err;
    }
  }

  async createToken(request: TokenRequest): Promise<string> {
    const { token } = await this.call<{ token: string }>('POST', '/meeting-tokens', {
      properties: {
        room_name: request.roomName,
        is_owner: request.owner,
        user_name: request.userName,
        user_id: request.userId.slice(0, 36),
        exp: seconds(request.expiresAt),
        eject_at_token_exp: true,
        ...(request.owner ? { enable_recording: 'cloud' } : {}),
      },
    });
    return token;
  }

  async deleteRoom(name: string): Promise<void> {
    try {
      await this.call('DELETE', `/rooms/${encodeURIComponent(name)}`);
    } catch {
      // Gone already, or Daily is down: the room expires on its own.
    }
  }
}

/** Local and tests: no video, just a page that says which room you'd be in. */
export class FakeRooms implements VideoRooms {
  readonly name = 'fake' as const;
  readonly rooms = new Map<string, RoomRequest>();
  readonly tokens: TokenRequest[] = [];

  constructor(private readonly publicApiUrl: string) {}

  createRoom(request: RoomRequest): Promise<Room> {
    this.rooms.set(request.name, request);
    return Promise.resolve({
      name: request.name,
      url: `${this.publicApiUrl}/v1/consultations/dev-room/${request.name}`,
    });
  }

  createToken(request: TokenRequest): Promise<string> {
    this.tokens.push(request);
    return Promise.resolve(
      `fake.${request.owner ? 'owner' : 'member'}.${randomBytes(12).toString('base64url')}`,
    );
  }

  deleteRoom(name: string): Promise<void> {
    this.rooms.delete(name);
    return Promise.resolve();
  }
}
