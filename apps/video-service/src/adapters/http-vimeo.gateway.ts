import { createHmac, timingSafeEqual } from 'node:crypto';

import { NotFoundError, UpstreamUnavailableError, ValidationFailedError } from '@ryh/errors';

import { type VideoStatus, type VimeoStreamFile } from '../domain/video.types';
import {
  type CreateTusUploadInput,
  type CreateTusUploadResult,
  type UpdateVimeoVideoInput,
  type VimeoGateway,
  type VimeoVideoDetails,
} from '../ports/vimeo.port';

export interface HttpVimeoGatewayOptions {
  apiBaseUrl: string;
  accessToken?: string;
  webhookSecret?: string;
  fetchImpl?: typeof fetch;
}

interface VimeoApiFile {
  quality?: string;
  type?: string;
  link?: string;
  width?: number;
  height?: number;
  size?: number;
  expires?: string;
}

interface VimeoApiVideoResponse {
  uri?: string;
  duration?: number;
  player_embed_url?: string;
  pictures?: { base_link?: string };
  upload?: { status?: string; upload_link?: string };
  transcode?: { status?: string };
  play?: {
    hls?: { link?: string };
    progressive?: VimeoApiFile[];
  };
  download?: VimeoApiFile[];
}

export function extractVimeoVideoId(uriOrId: string): string {
  const trimmed = uriOrId.trim();
  const match = /\/videos\/([^/?#]+)/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

function mapFiles(files: VimeoApiFile[] | undefined): VimeoStreamFile[] {
  if (!Array.isArray(files)) return [];
  return files
    .filter((f): f is VimeoApiFile & { link: string } => typeof f.link === 'string' && f.link.length > 0)
    .map((f) => ({
      quality: f.quality ?? 'unknown',
      type: f.type ?? 'video/mp4',
      link: f.link,
      ...(typeof f.width === 'number' ? { width: f.width } : {}),
      ...(typeof f.height === 'number' ? { height: f.height } : {}),
      ...(typeof f.size === 'number' ? { sizeBytes: f.size } : {}),
      ...(typeof f.expires === 'string' ? { expiresAt: f.expires } : {}),
    }));
}

function mapVimeoStatus(payload: VimeoApiVideoResponse): VideoStatus {
  const transcode = payload.transcode?.status;
  if (transcode === 'complete') return 'ready';
  if (transcode === 'error') return 'failed';
  if (transcode === 'in_progress') return 'processing';
  const upload = payload.upload?.status;
  if (upload === 'error') return 'failed';
  if (upload === 'complete') return 'processing';
  return 'uploading';
}

export class HttpVimeoGateway implements VimeoGateway {
  private readonly apiBaseUrl: string;
  private readonly accessToken: string | undefined;
  private readonly webhookSecret: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpVimeoGatewayOptions) {
    this.apiBaseUrl = options.apiBaseUrl.replace(/\/+$/, '');
    this.accessToken = options.accessToken;
    this.webhookSecret = options.webhookSecret;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async createTusUpload(input: CreateTusUploadInput): Promise<CreateTusUploadResult> {
    const body = {
      name: input.name,
      description: input.description ?? '',
      upload: {
        approach: 'tus',
        size: String(input.sizeBytes),
      },
      privacy: {
        view: 'disable',
        embed: 'public',
        download: input.allowDownload,
      },
    };

    const data = await this.request<VimeoApiVideoResponse>('POST', '/me/videos', body);
    const vimeoUri = data.uri;
    const uploadLink = data.upload?.upload_link;
    if (!vimeoUri || !uploadLink) {
      throw new UpstreamUnavailableError('Vimeo did not return an upload link');
    }
    return {
      vimeoVideoId: extractVimeoVideoId(vimeoUri),
      vimeoUri,
      uploadLink,
    };
  }

  async getVideoDetails(vimeoVideoId: string): Promise<VimeoVideoDetails> {
    const id = extractVimeoVideoId(vimeoVideoId);
    const data = await this.request<VimeoApiVideoResponse>(
      'GET',
      `/videos/${encodeURIComponent(id)}?fields=uri,duration,player_embed_url,pictures.base_link,upload.status,transcode.status,play,download`,
    );
    const vimeoUri = data.uri ?? `/videos/${id}`;
    return {
      vimeoVideoId: extractVimeoVideoId(vimeoUri),
      vimeoUri,
      status: mapVimeoStatus(data),
      durationSeconds: typeof data.duration === 'number' ? data.duration : null,
      embedUrl: data.player_embed_url ?? null,
      hlsUrl: data.play?.hls?.link ?? null,
      thumbnailUrl: data.pictures?.base_link ?? null,
      progressiveFiles: mapFiles(data.play?.progressive),
      downloadLinks: mapFiles(data.download),
    };
  }

  async updateVideoSettings(vimeoVideoId: string, input: UpdateVimeoVideoInput): Promise<void> {
    const id = extractVimeoVideoId(vimeoVideoId);
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.description !== undefined) body.description = input.description;
    if (input.allowDownload !== undefined) {
      body.privacy = { download: input.allowDownload };
    }
    if (Object.keys(body).length === 0) return;
    await this.request<void>('PATCH', `/videos/${encodeURIComponent(id)}`, body);
  }

  async deleteVideo(vimeoVideoId: string): Promise<void> {
    const id = extractVimeoVideoId(vimeoVideoId);
    await this.request<void>('DELETE', `/videos/${encodeURIComponent(id)}`, undefined, {
      ignoreNotFound: true,
    });
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean {
    if (!this.webhookSecret || !signatureHeader) return false;
    const provided = signatureHeader.startsWith('sha256=')
      ? signatureHeader.slice(7).trim()
      : signatureHeader.trim();
    const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options: { ignoreNotFound?: boolean } = {},
  ): Promise<T> {
    if (!this.accessToken) {
      throw new UpstreamUnavailableError('Vimeo access token is not configured');
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        method,
        headers: {
          Authorization: `bearer ${this.accessToken}`,
          Accept: 'application/vnd.vimeo.*+json;version=3.4',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new UpstreamUnavailableError('Could not reach Vimeo API');
    }

    if (response.status === 404) {
      if (options.ignoreNotFound) return undefined as T;
      throw new NotFoundError('Video was not found on Vimeo');
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      throw new ValidationFailedError(`Vimeo rejected the request (${response.status})`);
    }
    if (!response.ok) {
      throw new UpstreamUnavailableError(`Vimeo returned status ${response.status}`);
    }
    if (response.status === 204) return undefined as T;

    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
}
