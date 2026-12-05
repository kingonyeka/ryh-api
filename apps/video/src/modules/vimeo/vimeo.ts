import { AppError } from '@ryh/http';

/** What we keep from Vimeo about a video. */
export interface ProviderVideo {
  id: string;
  /** available (ready to play) · processing · failed */
  state: 'available' | 'processing' | 'failed';
  /** Vimeo's reason when failed. */
  error: string | null;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  /** The player URL to embed (player.vimeo.com/video/…, with its privacy hash if needed). */
  playerUrl: string | null;
}

export interface UploadTicket {
  id: string;
  /** The browser sends the file here with tus (resumable; e.g. tus-js-client). */
  uploadUrl: string;
}

/** The video host: Vimeo, or a fake for local and tests. */
export interface VideoProvider {
  readonly name: 'vimeo' | 'fake';
  /** A new, private video waiting for its file. */
  createUpload(input: { name: string; description: string; size: number }): Promise<UploadTicket>;
  /** An existing Vimeo video: made private and locked to our domains. */
  adopt(id: string, input: { name: string; description: string }): Promise<ProviderVideo>;
  /** A new private video Vimeo downloads from `link` itself (class recordings). */
  importFromUrl(input: {
    name: string;
    description: string;
    link: string;
  }): Promise<{ id: string }>;
  get(id: string): Promise<ProviderVideo>;
}

export class VideoProviderError extends AppError {
  constructor(message: string, status = 502, code = 'video_provider_unavailable') {
    super(status, code, message);
  }
}

/** "https://vimeo.com/1029384756", "https://vimeo.com/1029384756/ab12cd34ef", "1029384756" → ID. */
export function vimeoIdFrom(input: string): string | null {
  const trimmed = input.trim();
  if (/^\d{4,12}$/.test(trimmed)) return trimmed;
  const match = /vimeo\.com\/(?:.*\/)?(?:videos?\/)?(\d{4,12})(?:[/?#]|$)/.exec(trimmed);
  return match?.[1] ?? null;
}

interface VimeoVideo {
  uri?: string;
  status?: string;
  transcode?: { status?: string } | null;
  duration?: number;
  player_embed_url?: string | null;
  pictures?: { base_link?: string; sizes?: { width: number; link: string }[] } | null;
  upload?: { upload_link?: string } | null;
}

const FIELDS =
  'uri,status,transcode.status,duration,player_embed_url,pictures.base_link,pictures.sizes';

/**
 * Vimeo's REST API (v3.4, no SDK). Every video is **hidden from vimeo.com** (`privacy.view:
 * disable`), **embeddable only on our domains** (`privacy.embed: whitelist`, VIMEO_EMBED_DOMAINS)
 * and not downloadable. Our API hands its player URL only to people allowed to watch; a copied
 * embed won't play on anyone else's site.
 *
 * Needs an access token with the public, private, edit, upload and video_files scopes, and a
 * plan with domain-level privacy (Core or above).
 */
export class VimeoProvider implements VideoProvider {
  readonly name = 'vimeo' as const;

  constructor(
    private readonly token: string,
    private readonly embedDomains: readonly string[],
    private readonly fetchFn: typeof fetch = fetch,
    private readonly api = 'https://api.vimeo.com',
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.api}${path}`, {
        method,
        headers: {
          Authorization: `bearer ${this.token}`,
          Accept: 'application/vnd.vimeo.*+json;version=3.4',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new VideoProviderError(`Vimeo unreachable: ${String(err)}`);
    }
    if (res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => ({}))) as T & {
      error?: string;
      developer_message?: string;
    };
    if (res.status === 404)
      throw new VideoProviderError('Vimeo has no such video', 404, 'provider_video_not_found');
    if (!res.ok) {
      throw new VideoProviderError(
        `Vimeo ${res.status}: ${json.error ?? ''} ${json.developer_message ?? ''}`.trim(),
      );
    }
    return json;
  }

  private privacy() {
    return { view: 'disable', embed: 'whitelist', download: false, add: false, comments: 'nobody' };
  }

  private async allowDomains(id: string) {
    for (const domain of this.embedDomains) {
      await this.call('PUT', `/videos/${id}/privacy/domains/${encodeURIComponent(domain)}`);
    }
  }

  async createUpload(input: { name: string; description: string; size: number }) {
    const video = await this.call<VimeoVideo>('POST', '/me/videos', {
      upload: { approach: 'tus', size: input.size },
      name: input.name,
      description: input.description,
      privacy: this.privacy(),
      embed: { title: { name: 'hide', owner: 'hide', portrait: 'hide' } },
    });
    const id = idOf(video);
    if (!video.upload?.upload_link) throw new VideoProviderError('Vimeo returned no upload link');
    await this.allowDomains(id);
    return { id, uploadUrl: video.upload.upload_link };
  }

  async importFromUrl(input: { name: string; description: string; link: string }) {
    const video = await this.call<VimeoVideo>('POST', '/me/videos', {
      upload: { approach: 'pull', link: input.link },
      name: input.name,
      description: input.description,
      privacy: this.privacy(),
      embed: { title: { name: 'hide', owner: 'hide', portrait: 'hide' } },
    });
    const id = idOf(video);
    await this.allowDomains(id);
    return { id };
  }

  async adopt(id: string, input: { name: string; description: string }) {
    await this.call('PATCH', `/videos/${id}`, {
      name: input.name,
      description: input.description,
      privacy: this.privacy(),
      embed: { title: { name: 'hide', owner: 'hide', portrait: 'hide' } },
    });
    await this.allowDomains(id);
    return this.get(id);
  }

  async get(id: string): Promise<ProviderVideo> {
    return toProviderVideo(await this.call<VimeoVideo>('GET', `/videos/${id}?fields=${FIELDS}`));
  }
}

function idOf(video: VimeoVideo) {
  const id = /\/videos\/(\d+)/.exec(video.uri ?? '')?.[1];
  if (!id) throw new VideoProviderError('Vimeo returned no video ID');
  return id;
}

export function toProviderVideo(video: VimeoVideo): ProviderVideo {
  const status = video.status ?? '';
  const transcode = video.transcode?.status ?? '';
  const failed = /error|exceeded|unavailable/.test(status) || transcode === 'error';
  const available = status === 'available' && (transcode === '' || transcode === 'complete');
  const biggest = [...(video.pictures?.sizes ?? [])].sort((a, b) => b.width - a.width)[0];
  return {
    id: idOf(video),
    state: failed ? 'failed' : available ? 'available' : 'processing',
    error: failed ? `${status}${transcode ? ` (transcode ${transcode})` : ''}` : null,
    durationSeconds: video.duration && video.duration > 0 ? Math.round(video.duration) : null,
    thumbnailUrl:
      biggest?.link ?? (video.pictures?.base_link ? `${video.pictures.base_link}_1280x720` : null),
    playerUrl: video.player_embed_url ?? null,
  };
}

/** Local and tests: no Vimeo. Videos are "encoded" the first time they're checked. */
export class FakeProvider implements VideoProvider {
  readonly name = 'fake' as const;
  readonly videos = new Map<string, ProviderVideo>();
  private next = 1_000_000;

  constructor(private readonly publicApiUrl: string) {}

  private make(id: string): ProviderVideo {
    return {
      id,
      state: 'processing',
      error: null,
      durationSeconds: null,
      thumbnailUrl: null,
      playerUrl: `${this.publicApiUrl}/v1/videos/dev-player/${id}`,
    };
  }

  createUpload(): Promise<UploadTicket> {
    const id = String((this.next += 1));
    this.videos.set(id, this.make(id));
    return Promise.resolve({ id, uploadUrl: `${this.publicApiUrl}/v1/videos/dev-upload/${id}` });
  }

  importFromUrl(): Promise<{ id: string }> {
    const id = String((this.next += 1));
    this.videos.set(id, this.make(id));
    return Promise.resolve({ id });
  }

  adopt(id: string): Promise<ProviderVideo> {
    if (id === '404404')
      return Promise.reject(
        new VideoProviderError('Vimeo has no such video', 404, 'provider_video_not_found'),
      );
    if (!this.videos.has(id)) this.videos.set(id, this.make(id));
    return this.get(id);
  }

  /** Tests: what Vimeo says next. */
  set(id: string, changes: Partial<ProviderVideo>) {
    this.videos.set(id, { ...(this.videos.get(id) ?? this.make(id)), ...changes });
  }

  /** Tests: false keeps videos "processing" until `set` says otherwise. */
  autoFinish = true;

  get(id: string): Promise<ProviderVideo> {
    const video = this.videos.get(id);
    if (!video) {
      return Promise.reject(
        new VideoProviderError('Vimeo has no such video', 404, 'provider_video_not_found'),
      );
    }
    // The fake "encodes" instantly.
    if (this.autoFinish && video.state === 'processing') {
      const done = {
        ...video,
        state: 'available' as const,
        durationSeconds: video.durationSeconds ?? 600,
      };
      this.videos.set(id, done);
      return Promise.resolve(done);
    }
    return Promise.resolve(video);
  }
}
