import { randomBytes, randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { v2 as cloudinary } from 'cloudinary';
import { AppError } from '@ryh/http';
import type { StoredFile } from '../db/schema';

/**
 * Private files: members' assignment uploads, class slides, templates and resources. Nothing
 * here is public. The database keeps the key; each download gets a link that expires.
 */
export interface PrivateFiles {
  readonly driver: 'memory' | 's3' | 'cloudinary';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** A download link that works for `seconds` (default 15 minutes). */
  signedUrl(key: string, filename: string, seconds?: number): Promise<string>;
}

export const LINK_SECONDS = 15 * 60;

/** Tests: files kept in memory; "links" point at nothing. */
export class MemoryFiles implements PrivateFiles {
  readonly driver = 'memory' as const;
  readonly files = new Map<string, { body: Buffer; contentType: string }>();
  put(key: string, body: Buffer, contentType: string) {
    this.files.set(key, { body, contentType });
    return Promise.resolve();
  }
  delete(key: string) {
    this.files.delete(key);
    return Promise.resolve();
  }
  signedUrl(key: string, filename: string, seconds = LINK_SECONDS) {
    const expires = Math.floor(Date.now() / 1000) + seconds;
    return Promise.resolve(
      `memory://${key}?filename=${encodeURIComponent(filename)}&expires=${expires}`,
    );
  }
}

/** Amazon S3, and MinIO locally. The bucket stays private; links are presigned. */
export class S3Files implements PrivateFiles {
  readonly driver = 's3' as const;
  constructor(
    private readonly bucket: string,
    private readonly client: Pick<S3Client, 'send'> & Parameters<typeof getSignedUrl>[0],
  ) {}

  static create(options: {
    bucket: string;
    region: string;
    endpoint?: string | undefined;
    credentials?: { accessKeyId: string; secretAccessKey: string } | undefined;
  }) {
    return new S3Files(
      options.bucket,
      new S3Client({
        region: options.region,
        ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
        ...(options.credentials ? { credentials: options.credentials } : {}),
      }),
    );
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  signedUrl(key: string, filename: string, seconds = LINK_SECONDS) {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${filename.replace(/["\\]/g, '')}"`,
      }),
      { expiresIn: seconds },
    );
  }
}

/** The parts of the Cloudinary SDK used here; tests pass a fake. */
export interface CloudinaryRaw {
  upload(body: Buffer, publicId: string): Promise<void>;
  destroy(publicId: string): Promise<void>;
  downloadUrl(publicId: string, expiresAt: number): string;
}

/**
 * Cloudinary (Render staging): files are uploaded as "authenticated" raw files, so the
 * ordinary Cloudinary URL doesn't work; downloads go through signed, expiring links.
 */
export class CloudinaryFiles implements PrivateFiles {
  readonly driver = 'cloudinary' as const;
  constructor(
    private readonly folder: string,
    private readonly api: CloudinaryRaw,
  ) {}

  static create(url: string, folder: string) {
    const parsed = new URL(url);
    cloudinary.config({
      cloud_name: parsed.hostname,
      api_key: decodeURIComponent(parsed.username),
      api_secret: decodeURIComponent(parsed.password),
      secure: true,
    });
    const api: CloudinaryRaw = {
      upload: (body, publicId) =>
        new Promise((resolve, reject) => {
          cloudinary.uploader
            .upload_stream(
              {
                public_id: publicId,
                resource_type: 'raw',
                type: 'authenticated',
                overwrite: false,
              },
              (error) => (error ? reject(new Error(error.message)) : resolve()),
            )
            .end(body);
        }),
      destroy: async (publicId) => {
        await cloudinary.uploader.destroy(publicId, {
          resource_type: 'raw',
          type: 'authenticated',
          invalidate: true,
        });
      },
      downloadUrl: (publicId, expiresAt) =>
        cloudinary.utils.private_download_url(publicId, '', {
          resource_type: 'raw',
          type: 'authenticated',
          expires_at: expiresAt,
          attachment: true,
        }),
    };
    return new CloudinaryFiles(folder.replace(/^\/+|\/+$/g, ''), api);
  }

  private id(key: string) {
    return this.folder ? `${this.folder}/${key}` : key;
  }
  put(key: string, body: Buffer) {
    return this.api.upload(body, this.id(key));
  }
  delete(key: string) {
    return this.api.destroy(this.id(key));
  }
  signedUrl(key: string, _filename: string, seconds = LINK_SECONDS) {
    return Promise.resolve(
      this.api.downloadUrl(this.id(key), Math.floor(Date.now() / 1000) + seconds),
    );
  }
}

// ── what may be uploaded ──────────────────────────────────────────────────────────────────

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Recognised by their first bytes (the name and the browser's type can't be trusted). */
const KINDS = [
  { ext: 'pdf', type: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  { ext: 'png', type: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { ext: 'jpg', type: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  // Slides (PowerPoint) and other Office files are zip files: staff only.
  {
    ext: 'pptx',
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    magic: [0x50, 0x4b, 0x03, 0x04],
  },
] as const;

export type FileKind = (typeof KINDS)[number]['ext'];

/** Members may send PDF, JPG or PNG ("photos of handwritten notes are fine"). */
export const MEMBER_KINDS: readonly FileKind[] = ['pdf', 'png', 'jpg'];
export const STAFF_KINDS: readonly FileKind[] = ['pdf', 'png', 'jpg', 'pptx'];

export function detectKind(body: Buffer, allowed: readonly FileKind[]) {
  const kind = KINDS.find(
    (k) => allowed.includes(k.ext) && k.magic.every((byte, i) => body[i] === byte),
  );
  if (!kind) {
    throw new AppError(
      415,
      'file_type_not_allowed',
      `Upload a ${allowed.map((k) => k.toUpperCase()).join(', ')} file`,
    );
  }
  return kind;
}

/** A safe display name: no paths or odd characters, the right extension. */
export function cleanName(original: string, ext: string): string {
  const base = original
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]*$/, '')
    .replace(/[^\w .()-]+/g, '')
    .trim()
    .slice(0, 80);
  return `${base || 'file'}.${ext}`;
}

/** Checks a file, stores it under `folder` and returns what the database keeps. */
export async function storeFile(
  files: PrivateFiles,
  folder: string,
  upload: { buffer: Buffer; originalname: string },
  allowed: readonly FileKind[],
): Promise<StoredFile> {
  const kind = detectKind(upload.buffer, allowed);
  const key = `coaching/${folder}/${randomBytes(12).toString('hex')}.${kind.ext}`;
  await files.put(key, upload.buffer, kind.type);
  return {
    id: randomUUID(),
    key,
    name: cleanName(upload.originalname, kind.ext),
    bytes: upload.buffer.length,
    contentType: kind.type,
  };
}

/** A stored file as members and staff see it: with a fresh download link. */
export async function fileView(files: PrivateFiles, file: StoredFile) {
  return {
    id: file.id,
    name: file.name,
    bytes: file.bytes,
    contentType: file.contentType,
    url: await files.signedUrl(file.key, file.name),
  };
}
