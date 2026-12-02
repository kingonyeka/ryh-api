import { v2 as cloudinary, type UploadApiOptions } from 'cloudinary';
import type { FileStorage } from './file-storage';

/** The parts of the Cloudinary SDK this driver uses; tests pass a fake. */
export interface CloudinaryApi {
  upload(body: Buffer, options: UploadApiOptions): Promise<void>;
  destroy(publicId: string): Promise<void>;
  url(publicId: string, format: string): string;
}

export interface CloudinaryStorageOptions {
  /** cloudinary://<api_key>:<api_secret>@<cloud_name> (Cloudinary dashboard → API Keys). */
  url: string;
  /** Keeps environments apart inside one Cloudinary account, e.g. "ryh-staging". */
  folder: string;
}

/** Splits CLOUDINARY_URL into the SDK's settings. */
export function parseCloudinaryUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'cloudinary:' || !url.username || !url.password || !url.hostname) {
    throw new Error(
      'CLOUDINARY_URL must look like cloudinary://<api_key>:<api_secret>@<cloud_name>',
    );
  }
  return {
    cloud_name: url.hostname,
    api_key: decodeURIComponent(url.username),
    api_secret: decodeURIComponent(url.password),
  };
}

function sdkApi(options: CloudinaryStorageOptions): CloudinaryApi {
  cloudinary.config({ ...parseCloudinaryUrl(options.url), secure: true });
  return {
    upload: (body, uploadOptions) =>
      new Promise((resolve, reject) => {
        cloudinary.uploader
          .upload_stream(uploadOptions, (error) =>
            error ? reject(new Error(error.message)) : resolve(),
          )
          .end(body);
      }),
    destroy: async (publicId) => {
      await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true });
    },
    url: (publicId, format) =>
      cloudinary.url(publicId, { secure: true, format, urlAnalytics: false }),
  };
}

/**
 * Cloudinary, used on Render staging only. Used as plain storage: identity already resized the
 * photo, so no Cloudinary transformations are used and photos look the same on S3 later.
 */
export class CloudinaryStorage implements FileStorage {
  readonly driver = 'cloudinary' as const;
  private readonly api: CloudinaryApi;
  private readonly folder: string;

  constructor(options: CloudinaryStorageOptions, api?: CloudinaryApi) {
    this.api = api ?? sdkApi(options);
    this.folder = options.folder.replace(/^\/+|\/+$/g, '');
  }

  async put(key: string, body: Buffer): Promise<void> {
    const { publicId, format } = this.split(key);
    await this.api.upload(body, {
      public_id: publicId,
      resource_type: 'image',
      format,
      overwrite: false,
    });
  }

  async delete(key: string): Promise<void> {
    await this.api.destroy(this.split(key).publicId);
  }

  publicUrl(key: string): string {
    const { publicId, format } = this.split(key);
    return this.api.url(publicId, format);
  }

  /** "avatars/u1/abc.webp" → public ID "ryh-staging/avatars/u1/abc" + format "webp". */
  private split(key: string) {
    const dot = key.lastIndexOf('.');
    const name = dot > 0 ? key.slice(0, dot) : key;
    const format = dot > 0 ? key.slice(dot + 1) : 'webp';
    return { publicId: this.folder ? `${this.folder}/${name}` : name, format };
  }
}
