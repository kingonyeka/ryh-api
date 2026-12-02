/**
 * Where uploaded files (profile photos) are kept. The rest of identity only knows this
 * interface; which provider sits behind it is decided by STORAGE_DRIVER:
 *
 *   memory      tests (nothing leaves the process)
 *   s3          your laptop (MinIO in docker-compose) and AWS (Amazon S3)
 *   cloudinary  Render staging
 *
 * Keys look like "avatars/<userId>/<random>.webp". The database stores the key, never the URL,
 * so moving to another provider only means copying the files and changing settings.
 */
export interface FileStorage {
  /** Which driver this is, for logs. */
  readonly driver: 'memory' | 's3' | 'cloudinary';
  /** Saves a file. Keys are unique, so a file is never overwritten. */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Removes a file. Removing one that doesn't exist is not an error. */
  delete(key: string): Promise<void>;
  /** The public HTTPS address of a file (for <img src>). */
  publicUrl(key: string): string;
  /** Optional one-off setup at startup, e.g. creating the local MinIO bucket. */
  prepare?(): Promise<void>;
}
