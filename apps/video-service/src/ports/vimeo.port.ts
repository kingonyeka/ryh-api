import { type VideoStatus, type VimeoStreamFile } from '../domain/video.types';

export interface CreateTusUploadInput {
  name: string;
  description?: string;
  sizeBytes: number;
  allowDownload: boolean;
}

export interface CreateTusUploadResult {
  vimeoVideoId: string;
  vimeoUri: string;
  uploadLink: string;
}

export interface VimeoVideoDetails {
  vimeoVideoId: string;
  vimeoUri: string;
  status: VideoStatus;
  durationSeconds: number | null;
  embedUrl: string | null;
  hlsUrl: string | null;
  thumbnailUrl: string | null;
  progressiveFiles: VimeoStreamFile[];
  downloadLinks: VimeoStreamFile[];
}

export interface UpdateVimeoVideoInput {
  name?: string;
  description?: string;
  allowDownload?: boolean;
}

export interface VimeoGateway {
  createTusUpload(input: CreateTusUploadInput): Promise<CreateTusUploadResult>;
  getVideoDetails(vimeoVideoId: string): Promise<VimeoVideoDetails>;
  updateVideoSettings(vimeoVideoId: string, input: UpdateVimeoVideoInput): Promise<void>;
  deleteVideo(vimeoVideoId: string): Promise<void>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean;
}

export const VIMEO_GATEWAY = Symbol('VIMEO_GATEWAY');
