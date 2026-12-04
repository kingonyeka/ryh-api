import { DailyRooms, VideoProviderError } from './video';

/** A fetch that answers from a list and remembers what it was asked. */
function fakeFetch(...answers: [number, unknown][]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = answers.shift() ?? [500, { error: 'no answer' }];
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as unknown as typeof fetch;
  return { fn, calls, body: (i: number) => JSON.parse(calls[i]!.init.body as string) as unknown };
}

const opensAt = new Date('2026-12-07T14:30:00Z');
const closesAt = new Date('2026-12-07T16:00:00Z');

describe('Daily.co rooms', () => {
  it('makes a private room that opens and closes around the visit', async () => {
    const http = fakeFetch([200, { name: 'ryh-bk-1', url: 'https://ryh.daily.co/ryh-bk-1' }]);
    const daily = new DailyRooms('key_x', http.fn);
    expect(await daily.createRoom({ name: 'ryh-bk-1', opensAt, closesAt })).toEqual({
      name: 'ryh-bk-1',
      url: 'https://ryh.daily.co/ryh-bk-1',
    });
    expect(http.calls[0]!.url).toBe('https://api.daily.co/v1/rooms');
    expect(http.calls[0]!.init.headers).toMatchObject({ Authorization: 'Bearer key_x' });
    expect(http.body(0)).toEqual({
      name: 'ryh-bk-1',
      privacy: 'private',
      properties: {
        nbf: opensAt.getTime() / 1000,
        exp: closesAt.getTime() / 1000,
        eject_at_room_exp: true,
        max_participants: 4,
        enable_chat: true,
        enable_prejoin_ui: true,
        enable_recording: 'cloud',
        enable_transcription_storage: true,
      },
    });
  });

  it('uses the room if a retry finds it made already', async () => {
    const http = fakeFetch(
      [400, { error: 'invalid-request-error', info: 'a room named ryh-bk-1 already exists' }],
      [200, { name: 'ryh-bk-1', url: 'https://ryh.daily.co/ryh-bk-1' }],
    );
    const daily = new DailyRooms('key_x', http.fn);
    expect((await daily.createRoom({ name: 'ryh-bk-1', opensAt, closesAt })).url).toBe(
      'https://ryh.daily.co/ryh-bk-1',
    );
    expect(http.calls[1]!.init.method).toBe('GET');
    expect(http.calls[1]!.url).toBe('https://api.daily.co/v1/rooms/ryh-bk-1');
  });

  it('tokens: owner can record, members cannot; both leave when it expires', async () => {
    const http = fakeFetch([200, { token: 'owner-t' }], [200, { token: 'member-t' }]);
    const daily = new DailyRooms('key_x', http.fn);
    const expiresAt = closesAt;
    expect(
      await daily.createToken({
        roomName: 'r',
        owner: true,
        userName: 'Dr. Dieter',
        userId: 's1',
        expiresAt,
      }),
    ).toBe('owner-t');
    expect(
      await daily.createToken({
        roomName: 'r',
        owner: false,
        userName: 'Tolu',
        userId: 'u'.repeat(40),
        expiresAt,
      }),
    ).toBe('member-t');
    expect(http.body(0)).toEqual({
      properties: {
        room_name: 'r',
        is_owner: true,
        user_name: 'Dr. Dieter',
        user_id: 's1',
        exp: closesAt.getTime() / 1000,
        eject_at_token_exp: true,
        enable_recording: 'cloud',
      },
    });
    expect(http.body(1)).toMatchObject({
      properties: { is_owner: false, user_id: 'u'.repeat(36) },
    });
    expect((http.body(1) as { properties: object }).properties).not.toHaveProperty(
      'enable_recording',
    );
  });

  it('errors become "try again"; deleting never fails', async () => {
    const http = fakeFetch([500, { error: 'server-error' }], [404, { error: 'not-found' }]);
    const daily = new DailyRooms('key_x', http.fn);
    await expect(daily.createRoom({ name: 'x', opensAt, closesAt })).rejects.toBeInstanceOf(
      VideoProviderError,
    );
    await expect(daily.deleteRoom('gone')).resolves.toBeUndefined();
    expect(http.calls[1]!.init.method).toBe('DELETE');
    const offline = new DailyRooms('key_x', () => Promise.reject(new Error('offline')));
    await expect(
      offline.createToken({
        roomName: 'r',
        owner: false,
        userName: 'T',
        userId: 'u',
        expiresAt: closesAt,
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'video_provider_unavailable',
    });
  });
});
