import { createHmac } from 'node:crypto';

import { NotFoundError, UpstreamUnavailableError, ValidationFailedError } from '@ryh/errors';

import { extractVimeoVideoId, HttpVimeoGateway } from './http-vimeo.gateway';

describe('HttpVimeoGateway', () => {
  it('extracts numeric ID from Vimeo URIs and raw IDs', () => {
    expect(extractVimeoVideoId('/videos/987654321')).toBe('987654321');
    expect(extractVimeoVideoId('https://api.vimeo.com/videos/12345?fields=uri')).toBe('12345');
    expect(extractVimeoVideoId('555111')).toBe('555111');
  });

  it('throws UpstreamUnavailableError when VIMEO_ACCESS_TOKEN is missing', async () => {
    const gateway = new HttpVimeoGateway({ apiBaseUrl: 'https://api.vimeo.com' });
    await expect(
      gateway.createTusUpload({ name: 'Test', sizeBytes: 1024, allowDownload: true }),
    ).rejects.toThrow(UpstreamUnavailableError);
  });

  it('creates a Vimeo TUS upload ticket with expected headers and body', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          uri: '/videos/424242',
          upload: { upload_link: 'https://tus.vimeo.com/files/upload_abc' },
        }),
        { status: 201 },
      ),
    );
    const gateway = new HttpVimeoGateway({
      apiBaseUrl: 'https://api.vimeo.com/',
      accessToken: 'vimeo_tok_123',
      fetchImpl: fetchMock,
    });

    const result = await gateway.createTusUpload({
      name: 'Gut Health Lesson',
      description: 'Intro lesson',
      sizeBytes: 204800,
      allowDownload: true,
    });

    expect(result).toEqual({
      vimeoVideoId: '424242',
      vimeoUri: '/videos/424242',
      uploadLink: 'https://tus.vimeo.com/files/upload_abc',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.vimeo.com/me/videos',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'bearer vimeo_tok_123',
          Accept: 'application/vnd.vimeo.*+json;version=3.4',
        }),
      }),
    );
  });

  it('throws UpstreamUnavailableError if Vimeo omits upload_link', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ uri: '/videos/1' }), { status: 200 }));
    const gateway = new HttpVimeoGateway({
      apiBaseUrl: 'https://api.vimeo.com',
      accessToken: 'tok',
      fetchImpl: fetchMock,
    });

    await expect(
      gateway.createTusUpload({ name: 'No link', sizeBytes: 100, allowDownload: false }),
    ).rejects.toThrow(UpstreamUnavailableError);
  });

  it('parses Vimeo video details across transcode states, streams, and download links', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          uri: '/videos/777',
          duration: 320,
          player_embed_url: 'https://player.vimeo.com/video/777',
          pictures: { base_link: 'https://i.vimeocdn.com/video/777' },
          upload: { status: 'complete' },
          transcode: { status: 'complete' },
          play: {
            hls: { link: 'https://player.vimeo.com/external/777.m3u8' },
            progressive: [
              {
                quality: 'hd',
                type: 'video/mp4',
                link: 'https://cdn.vimeo.com/777-hd.mp4',
                width: 1280,
                height: 720,
                size: 50000,
              },
            ],
          },
          download: [
            {
              quality: 'source',
              type: 'video/mp4',
              link: 'https://cdn.vimeo.com/777-source.mp4',
              expires: '2026-12-06T00:00:00Z',
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const gateway = new HttpVimeoGateway({
      apiBaseUrl: 'https://api.vimeo.com',
      accessToken: 'tok',
      fetchImpl: fetchMock,
    });

    const details = await gateway.getVideoDetails('/videos/777');
    expect(details).toEqual({
      vimeoVideoId: '777',
      vimeoUri: '/videos/777',
      status: 'ready',
      durationSeconds: 320,
      embedUrl: 'https://player.vimeo.com/video/777',
      hlsUrl: 'https://player.vimeo.com/external/777.m3u8',
      thumbnailUrl: 'https://i.vimeocdn.com/video/777',
      progressiveFiles: [
        {
          quality: 'hd',
          type: 'video/mp4',
          link: 'https://cdn.vimeo.com/777-hd.mp4',
          width: 1280,
          height: 720,
          sizeBytes: 50000,
        },
      ],
      downloadLinks: [
        {
          quality: 'source',
          type: 'video/mp4',
          link: 'https://cdn.vimeo.com/777-source.mp4',
          expiresAt: '2026-12-06T00:00:00Z',
        },
      ],
    });
  });

  it('maps in_progress, error, and uploading statuses and handles 404/400/500/network errors', async () => {
    const responses = [
      new Response(JSON.stringify({ transcode: { status: 'in_progress' } }), { status: 200 }),
      new Response(JSON.stringify({ transcode: { status: 'error' } }), { status: 200 }),
      new Response(JSON.stringify({ upload: { status: 'complete' } }), { status: 200 }),
      new Response(JSON.stringify({ upload: { status: 'error' } }), { status: 200 }),
      new Response(JSON.stringify({ upload: { status: 'in_progress' } }), { status: 200 }),
      new Response('not found', { status: 404 }),
      new Response('bad request', { status: 400 }),
      new Response('server error', { status: 502 }),
      new Response(null, { status: 204 }),
      new Response('not found', { status: 404 }),
    ];
    let idx = 0;
    const fetchMock = jest.fn().mockImplementation(() => {
      const next = responses[idx++];
      if (!next) return Promise.reject(new Error('network down'));
      return Promise.resolve(next);
    });
    const gateway = new HttpVimeoGateway({
      apiBaseUrl: 'https://api.vimeo.com',
      accessToken: 'tok',
      fetchImpl: fetchMock,
    });

    expect((await gateway.getVideoDetails('1')).status).toBe('processing');
    expect((await gateway.getVideoDetails('2')).status).toBe('failed');
    expect((await gateway.getVideoDetails('3')).status).toBe('processing');
    expect((await gateway.getVideoDetails('4')).status).toBe('failed');
    expect((await gateway.getVideoDetails('5')).status).toBe('uploading');

    await expect(gateway.getVideoDetails('6')).rejects.toThrow(NotFoundError);
    await expect(gateway.getVideoDetails('7')).rejects.toThrow(ValidationFailedError);
    await expect(gateway.getVideoDetails('8')).rejects.toThrow(UpstreamUnavailableError);
    await expect(
      gateway.updateVideoSettings('9', { name: 'Updated', allowDownload: false }),
    ).resolves.toBeUndefined();
    await expect(gateway.updateVideoSettings('9', {})).resolves.toBeUndefined();
    await expect(gateway.deleteVideo('10')).resolves.toBeUndefined();
    await expect(gateway.getVideoDetails('11')).rejects.toThrow(UpstreamUnavailableError);
  });

  it('verifies Vimeo HMAC-SHA256 webhook signatures', () => {
    const secret = 'vimeo_whsec_test';
    const gateway = new HttpVimeoGateway({
      apiBaseUrl: 'https://api.vimeo.com',
      accessToken: 'tok',
      webhookSecret: secret,
    });
    const body = JSON.stringify({ uri: '/videos/777' });
    const sig = createHmac('sha256', secret).update(body).digest('hex');

    expect(gateway.verifyWebhookSignature(body, sig)).toBe(true);
    expect(gateway.verifyWebhookSignature(body, `sha256=${sig}`)).toBe(true);
    expect(gateway.verifyWebhookSignature(body, 'bad_sig')).toBe(false);
    expect(gateway.verifyWebhookSignature(body, undefined)).toBe(false);
  });
});
