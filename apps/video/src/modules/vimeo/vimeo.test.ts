import { toProviderVideo, vimeoIdFrom, VimeoProvider } from './vimeo';

function fakeFetch(...answers: [number, unknown][]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = answers.shift() ?? [200, {}];
    return Promise.resolve(
      status === 204
        ? new Response(null, { status })
        : new Response(JSON.stringify(body), { status }),
    );
  }) as unknown as typeof fetch;
  return {
    fn,
    calls,
    body: (i: number) => JSON.parse(calls[i]!.init.body as string) as Record<string, unknown>,
  };
}

const PRIVACY = {
  view: 'disable',
  embed: 'whitelist',
  download: false,
  add: false,
  comments: 'nobody',
};

describe('Vimeo', () => {
  it('pull import: Vimeo fetches a class recording from a link, privately', async () => {
    const http = fakeFetch([201, { uri: '/videos/555666777' }], [204, null]);
    const vimeo = new VimeoProvider('tok', ['app.reclaim.test'], http.fn);
    expect(
      await vimeo.importFromUrl({
        name: 'Week 1',
        description: 'Live class replay',
        link: 'https://dl/rec.mp4',
      }),
    ).toEqual({ id: '555666777' });
    expect(http.body(0)).toMatchObject({
      upload: { approach: 'pull', link: 'https://dl/rec.mp4' },
      privacy: PRIVACY,
    });
    expect(http.calls[1]!.url).toBe(
      'https://api.vimeo.com/videos/555666777/privacy/domains/app.reclaim.test',
    );
  });

  it('upload: a hidden video locked to our domains, with a tus link', async () => {
    const http = fakeFetch(
      [
        201,
        {
          uri: '/videos/987654321',
          upload: { upload_link: 'https://us-files.tus.vimeo.com/files/abc' },
        },
      ],
      [204, null],
      [204, null],
    );
    const vimeo = new VimeoProvider('tok', ['app.reclaim.test', 'staging.reclaim.test'], http.fn);
    expect(await vimeo.createUpload({ name: 'Masterclass', description: 'd', size: 1234 })).toEqual(
      {
        id: '987654321',
        uploadUrl: 'https://us-files.tus.vimeo.com/files/abc',
      },
    );
    expect(http.calls[0]!.url).toBe('https://api.vimeo.com/me/videos');
    expect(http.calls[0]!.init.headers).toMatchObject({
      Authorization: 'bearer tok',
      Accept: 'application/vnd.vimeo.*+json;version=3.4',
    });
    expect(http.body(0)).toMatchObject({
      upload: { approach: 'tus', size: 1234 },
      name: 'Masterclass',
      privacy: PRIVACY,
    });
    expect(http.calls.slice(1).map((c) => `${c.init.method} ${c.url}`)).toEqual([
      'PUT https://api.vimeo.com/videos/987654321/privacy/domains/app.reclaim.test',
      'PUT https://api.vimeo.com/videos/987654321/privacy/domains/staging.reclaim.test',
    ]);
  });

  it('adopt an existing video, then read its status', async () => {
    const video = {
      uri: '/videos/555',
      status: 'available',
      transcode: { status: 'complete' },
      duration: 612.4,
      player_embed_url: 'https://player.vimeo.com/video/555?h=ff',
      pictures: {
        base_link: 'https://i.vimeocdn.com/video/9',
        sizes: [
          { width: 640, link: 'small' },
          { width: 1920, link: 'big' },
        ],
      },
    };
    const http = fakeFetch([200, {}], [204, null], [200, video]);
    const vimeo = new VimeoProvider('tok', ['app.reclaim.test'], http.fn);
    expect(await vimeo.adopt('555', { name: 'T', description: '' })).toEqual({
      id: '555',
      state: 'available',
      error: null,
      durationSeconds: 612,
      thumbnailUrl: 'big',
      playerUrl: 'https://player.vimeo.com/video/555?h=ff',
    });
    expect(http.calls[0]!.init.method).toBe('PATCH');
    expect(http.body(0)).toMatchObject({ privacy: PRIVACY });
    expect(http.calls[2]!.url).toContain('/videos/555?fields=');
  });

  it('statuses and errors', async () => {
    expect(
      toProviderVideo({
        uri: '/videos/1',
        status: 'transcoding',
        transcode: { status: 'in_progress' },
      }).state,
    ).toBe('processing');
    expect(toProviderVideo({ uri: '/videos/1', status: 'uploading_error' })).toMatchObject({
      state: 'failed',
      error: 'uploading_error',
    });
    expect(
      toProviderVideo({ uri: '/videos/1', status: 'available', transcode: { status: 'error' } })
        .state,
    ).toBe('failed');
    expect(
      toProviderVideo({ uri: '/videos/1', status: 'available', pictures: { base_link: 'b' } })
        .thumbnailUrl,
    ).toBe('b_1280x720');
    expect(() => toProviderVideo({ status: 'available' })).toThrow(/no video ID/);

    const vimeo = (status: number, body: unknown) =>
      new VimeoProvider('t', ['a.test'], fakeFetch([status, body]).fn);
    await expect(vimeo(404, { error: 'nope' }).get('1')).rejects.toMatchObject({
      status: 404,
      code: 'provider_video_not_found',
    });
    await expect(vimeo(500, { error: 'boom' }).get('1')).rejects.toMatchObject({
      status: 502,
      code: 'video_provider_unavailable',
    });
    await expect(
      vimeo(201, { uri: '/videos/1' }).createUpload({ name: 'x', description: '', size: 1 }),
    ).rejects.toThrow(/no upload link/);
    const offline = new VimeoProvider('t', [], () => Promise.reject(new Error('down')));
    await expect(offline.get('1')).rejects.toMatchObject({ status: 502 });
  });

  it('reads Vimeo links', () => {
    expect(vimeoIdFrom('1029384756')).toBe('1029384756');
    expect(vimeoIdFrom('https://vimeo.com/1029384756')).toBe('1029384756');
    expect(vimeoIdFrom('https://vimeo.com/1029384756/ab12cd34ef?share=copy')).toBe('1029384756');
    expect(vimeoIdFrom('https://vimeo.com/manage/videos/1029384756')).toBe('1029384756');
    expect(vimeoIdFrom('https://player.vimeo.com/video/1029384756?h=ab')).toBe('1029384756');
    expect(vimeoIdFrom('https://youtube.com/watch?v=x')).toBeNull();
  });
});
