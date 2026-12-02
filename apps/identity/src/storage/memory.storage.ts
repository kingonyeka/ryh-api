import type { FileStorage } from './file-storage';

/** Keeps files in memory. Used by the tests; refused in production by the config. */
export class MemoryStorage implements FileStorage {
  readonly driver = 'memory' as const;
  readonly files = new Map<string, { body: Buffer; contentType: string }>();

  constructor(private readonly baseUrl = 'http://storage.test') {}

  put(key: string, body: Buffer, contentType: string): Promise<void> {
    this.files.set(key, { body, contentType });
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.files.delete(key);
    return Promise.resolve();
  }

  publicUrl(key: string): string {
    return `${this.baseUrl}/${key}`;
  }
}
