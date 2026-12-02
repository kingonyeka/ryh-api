import {
  CreateBucketCommand,
  DeleteObjectCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { FileStorage } from './file-storage';

export interface S3StorageOptions {
  bucket: string;
  region: string;
  /** Base of the public URLs, e.g. a CloudFront domain on AWS or http://localhost:9000/ryh-dev for MinIO. */
  publicBaseUrl: string;
  /** Only for MinIO (local). Empty on AWS, where the SDK finds the S3 endpoint itself. */
  endpoint?: string | undefined;
  /** Only for MinIO. On AWS the server's IAM role provides access, so no keys are stored. */
  credentials?: { accessKeyId: string; secretAccessKey: string } | undefined;
  /** Local only: create the bucket (with public read access to avatars) at startup. */
  createBucket?: boolean;
}

/** The minimum of the S3 client this driver uses; tests pass a fake. */
export type S3Sender = Pick<S3Client, 'send'>;

/** Amazon S3 on AWS, and MinIO on your laptop (MinIO speaks the same API). */
export class S3Storage implements FileStorage {
  readonly driver = 's3' as const;
  private readonly client: S3Sender;
  private readonly baseUrl: string;

  constructor(
    private readonly options: S3StorageOptions,
    client?: S3Sender,
  ) {
    this.client =
      client ??
      new S3Client({
        region: options.region,
        ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
        ...(options.credentials ? { credentials: options.credentials } : {}),
      });
    this.baseUrl = options.publicBaseUrl.replace(/\/+$/, '');
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        // Keys never change content, so browsers and CDNs may cache them for a year.
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
  }

  publicUrl(key: string): string {
    return `${this.baseUrl}/${key}`;
  }

  async prepare(): Promise<void> {
    if (!this.options.createBucket) return;
    const Bucket = this.options.bucket;
    try {
      await this.client.send(new CreateBucketCommand({ Bucket }));
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw err;
    }
    // Profile photos are public (like any avatar); nothing else in the bucket is.
    await this.client.send(
      new PutBucketPolicyCommand({
        Bucket,
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Principal: '*',
              Action: ['s3:GetObject'],
              Resource: [`arn:aws:s3:::${Bucket}/avatars/*`],
            },
          ],
        }),
      }),
    );
  }
}
