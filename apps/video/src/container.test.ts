import type { VideoConfig } from './config';
import { videoDatabaseUrl } from './container';

const base = { VIDEO_DATABASE_URL: 'postgres://u:p@db:5432/identity' } as VideoConfig;

describe('videoDatabaseUrl', () => {
  it('points the shared URL at VIDEO_DATABASE_NAME', () => {
    expect(videoDatabaseUrl({ ...base, VIDEO_DATABASE_NAME: 'video' })).toBe(
      'postgres://u:p@db:5432/video',
    );
  });

  it('keeps the URL as it is when no name is set', () => {
    expect(videoDatabaseUrl(base)).toBe(base.VIDEO_DATABASE_URL);
  });
});
