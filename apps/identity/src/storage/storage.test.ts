import type { IdentityConfig } from '../config';
import { CloudinaryStorage, parseCloudinaryUrl, type CloudinaryApi } from './cloudinary.storage';
import { createStorage } from './create-storage';
import type { FileStorage } from './file-storage';
import { MemoryStorage } from './memory.storage';
import { S3Storage, type S3Sender } from './s3.storage';

/** A fake S3/MinIO: records every command and keeps objects in a Map. */
function fakeS3(options: { failCreateWith?: string } = {}) {
  const objects = new Map<string, unknown>();
  const commands: { name: string; input: Record<string, unknown> }[] = [];
  const sender: S3Sender = {
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const name = command.constructor.name;
      commands.push({ name, input: command.input });
      if (name === 'PutObjectCommand') objects.set(String(command.input.Key), command.input.Body);
      if (name === 'DeleteObjectCommand') objects.delete(String(command.input.Key));
      if (name === 'CreateBucketCommand' && options.failCreateWith) {
        return Promise.reject(
          Object.assign(new Error(options.failCreateWith), { name: options.failCreateWith }),
        );
      }
      return Promise.resolve({});
    },
  };
  return { sender, objects, commands };
}

/** A fake Cloudinary SDK. */
function fakeCloudinary() {
  const uploads = new Map<string, Record<string, unknown>>();
  const api: CloudinaryApi = {
    upload: (_body, options) => {
      uploads.set(options.public_id!, options);
      return Promise.resolve();
    },
    destroy: (publicId) => {
      uploads.delete(publicId);
      return Promise.resolve();
    },
    url: (publicId, format) => `https://res.cloudinary.com/demo/image/upload/${publicId}.${format}`,
  };
  return { api, uploads };
}

/** The contract every driver must pass, so switching drivers never changes behaviour. */
const drivers: [string, () => { storage: FileStorage; stored: () => number }][] = [
  [
    'memory',
    () => {
      const storage = new MemoryStorage();
      return { storage, stored: () => storage.files.size };
    },
  ],
  [
    's3',
    () => {
      const s3 = fakeS3();
      const storage = new S3Storage(
        { bucket: 'b', region: 'us-east-1', publicBaseUrl: 'https://cdn.example.com/' },
        s3.sender,
      );
      return { storage, stored: () => s3.objects.size };
    },
  ],
  [
    'cloudinary',
    () => {
      const cloud = fakeCloudinary();
      const storage = new CloudinaryStorage(
        { url: 'cloudinary://k:s@demo', folder: 'ryh-test' },
        cloud.api,
      );
      return { storage, stored: () => cloud.uploads.size };
    },
  ],
];

describe.each(drivers)('%s storage (shared contract)', (_name, make) => {
  it('stores, links to and deletes a file', async () => {
    const { storage, stored } = make();
    const key = 'avatars/user-1/abc.webp';

    await storage.put(key, Buffer.from('photo'), 'image/webp');
    expect(stored()).toBe(1);
    expect(storage.publicUrl(key)).toMatch(/^https?:\/\/.+avatars\/user-1\/abc\.webp$/);

    await storage.delete(key);
    expect(stored()).toBe(0);
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });
});

describe('S3Storage', () => {
  it('uploads with the content type and a long cache lifetime', async () => {
    const s3 = fakeS3();
    const storage = new S3Storage(
      { bucket: 'ryh-dev', region: 'us-east-1', publicBaseUrl: 'http://localhost:9000/ryh-dev' },
      s3.sender,
    );
    await storage.put('avatars/u/x.webp', Buffer.from('x'), 'image/webp');
    expect(s3.commands[0]).toMatchObject({
      name: 'PutObjectCommand',
      input: {
        Bucket: 'ryh-dev',
        Key: 'avatars/u/x.webp',
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      },
    });
    expect(storage.publicUrl('avatars/u/x.webp')).toBe(
      'http://localhost:9000/ryh-dev/avatars/u/x.webp',
    );
  });

  it('creates the local bucket with public read access to avatars only', async () => {
    const s3 = fakeS3({ failCreateWith: 'BucketAlreadyOwnedByYou' });
    const storage = new S3Storage(
      { bucket: 'ryh-dev', region: 'us-east-1', publicBaseUrl: 'http://x', createBucket: true },
      s3.sender,
    );
    await storage.prepare();
    const policy = s3.commands.find((c) => c.name === 'PutBucketPolicyCommand')!;
    expect(JSON.parse(policy.input.Policy as string).Statement[0].Resource).toEqual([
      'arn:aws:s3:::ryh-dev/avatars/*',
    ]);
  });

  it('does nothing at startup on AWS, and reports real bucket errors', async () => {
    const quiet = fakeS3();
    await new S3Storage(
      { bucket: 'b', region: 'r', publicBaseUrl: 'http://x' },
      quiet.sender,
    ).prepare();
    expect(quiet.commands).toHaveLength(0);

    const broken = fakeS3({ failCreateWith: 'AccessDenied' });
    await expect(
      new S3Storage(
        { bucket: 'b', region: 'r', publicBaseUrl: 'http://x', createBucket: true },
        broken.sender,
      ).prepare(),
    ).rejects.toThrow('AccessDenied');
  });

  it('builds a real client for MinIO and for AWS', () => {
    expect(
      new S3Storage({
        bucket: 'b',
        region: 'us-east-1',
        publicBaseUrl: 'http://localhost:9000/b',
        endpoint: 'http://localhost:9000',
        credentials: { accessKeyId: 'a', secretAccessKey: 's' },
      }).driver,
    ).toBe('s3');
    expect(
      new S3Storage({ bucket: 'b', region: 'us-east-1', publicBaseUrl: 'https://x' }).driver,
    ).toBe('s3');
  });
});

describe('CloudinaryStorage', () => {
  it('stores under the environment folder without transformations', async () => {
    const cloud = fakeCloudinary();
    const storage = new CloudinaryStorage(
      { url: 'cloudinary://k:s@demo', folder: '/ryh-staging/' },
      cloud.api,
    );
    await storage.put('avatars/u1/abc.webp', Buffer.from('x'));
    expect(cloud.uploads.get('ryh-staging/avatars/u1/abc')).toMatchObject({
      format: 'webp',
      resource_type: 'image',
      overwrite: false,
    });
    expect(storage.publicUrl('avatars/u1/abc.webp')).toBe(
      'https://res.cloudinary.com/demo/image/upload/ryh-staging/avatars/u1/abc.webp',
    );
  });

  it('reads CLOUDINARY_URL and refuses a malformed one', () => {
    expect(parseCloudinaryUrl('cloudinary://key:se%2Fcret@my-cloud')).toEqual({
      cloud_name: 'my-cloud',
      api_key: 'key',
      api_secret: 'se/cret',
    });
    expect(() => parseCloudinaryUrl('https://key:secret@my-cloud')).toThrow(/CLOUDINARY_URL/);
  });

  it('configures the real SDK and builds plain URLs', () => {
    const storage = new CloudinaryStorage({ url: 'cloudinary://k:s@demo', folder: '' });
    expect(storage.publicUrl('avatars/u1/abc.webp')).toBe(
      'https://res.cloudinary.com/demo/image/upload/v1/avatars/u1/abc.webp',
    );
  });
});

describe('createStorage', () => {
  const base = { CLOUDINARY_FOLDER: 'ryh', S3_CREATE_BUCKET: false } as IdentityConfig;

  it('picks the driver named by STORAGE_DRIVER', () => {
    expect(createStorage({ ...base, STORAGE_DRIVER: 'memory' }).driver).toBe('memory');
    expect(
      createStorage({
        ...base,
        STORAGE_DRIVER: 'cloudinary',
        CLOUDINARY_URL: 'cloudinary://k:s@demo',
      }).driver,
    ).toBe('cloudinary');
    expect(
      createStorage({
        ...base,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'b',
        S3_REGION: 'us-east-1',
        S3_PUBLIC_BASE_URL: 'http://localhost:9000/b',
        S3_ENDPOINT: 'http://localhost:9000',
        S3_ACCESS_KEY_ID: 'a',
        S3_SECRET_ACCESS_KEY: 's',
      }).driver,
    ).toBe('s3');
    expect(
      createStorage({
        ...base,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'b',
        S3_REGION: 'us-east-1',
        S3_PUBLIC_BASE_URL: 'https://cdn.example.com',
      }).driver,
    ).toBe('s3');
  });
});
