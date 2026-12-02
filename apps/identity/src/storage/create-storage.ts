import type { IdentityConfig } from '../config';
import { CloudinaryStorage } from './cloudinary.storage';
import type { FileStorage } from './file-storage';
import { MemoryStorage } from './memory.storage';
import { S3Storage } from './s3.storage';

/** Picks the storage driver from STORAGE_DRIVER. The config has already checked its settings. */
export function createStorage(config: IdentityConfig): FileStorage {
  switch (config.STORAGE_DRIVER) {
    case 'cloudinary':
      return new CloudinaryStorage({
        url: config.CLOUDINARY_URL!,
        folder: config.CLOUDINARY_FOLDER,
      });
    case 's3':
      return new S3Storage({
        bucket: config.S3_BUCKET!,
        region: config.S3_REGION!,
        publicBaseUrl: config.S3_PUBLIC_BASE_URL!,
        endpoint: config.S3_ENDPOINT,
        credentials:
          config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
            ? {
                accessKeyId: config.S3_ACCESS_KEY_ID,
                secretAccessKey: config.S3_SECRET_ACCESS_KEY,
              }
            : undefined,
        createBucket: config.S3_CREATE_BUCKET,
      });
    case 'memory':
      return new MemoryStorage();
  }
}
