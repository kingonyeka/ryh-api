import { ClassRoomError, DailyClassRooms, FakeClassRooms, vttToText } from './rooms';

type Reply = { status?: number; body?: unknown; text?: string };

/** A fetch that answers from a list, and remembers what was asked. */
function fakeFetch(replies: Reply[]) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fn = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const reply = replies.shift();
    if (!reply) return Promise.reject(new Error('network down'));
    const text = reply.text ?? (reply.body === undefined ? '' : JSON.stringify(reply.body));
    return Promise.resolve(new Response(text, { status: reply.status ?? 200 }));
  };
  return { fn: fn as unknown as typeof fetch, calls };
}

const room = { id: 'r1', name: 'ryh-class-1', url: 'https://ryh.daily.co/ryh-class-1' };
const request = {
  name: 'ryh-class-1',
  opensAt: new Date('2027-01-12T23:30:00Z'),
  closesAt: new Date('2027-01-13T02:30:00Z'),
  maxParticipants: 25,
};

describe('Daily rooms', () => {
  it('makes a private recorded room, and reuses one that exists', async () => {
    const ok = fakeFetch([{ body: room }]);
    expect(await new DailyClassRooms('key', ok.fn).createRoom(request)).toEqual(room);
    const sent = JSON.parse(ok.calls[0]!.init!.body as string);
    expect(sent).toMatchObject({
      privacy: 'private',
      properties: { enable_recording: 'cloud', max_participants: 25 },
    });
    expect((ok.calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer key');

    const exists = fakeFetch([
      {
        status: 400,
        body: { error: 'invalid-request-error', info: 'a room named ryh-class-1 already exists' },
      },
      { body: room },
    ]);
    expect(await new DailyClassRooms('key', exists.fn).createRoom(request)).toEqual(room);
    expect(exists.calls[1]!.url).toBe('https://api.daily.co/v1/rooms/ryh-class-1');

    const broken = fakeFetch([{ status: 500, body: { error: 'server' } }]);
    await expect(new DailyClassRooms('key', broken.fn).createRoom(request)).rejects.toBeInstanceOf(
      ClassRoomError,
    );
    await expect(
      new DailyClassRooms('key', fakeFetch([]).fn).createRoom(request),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("gives the host a token that starts the recording; members don't", async () => {
    const f = fakeFetch([{ body: { token: 'host' } }, { body: { token: 'member' } }]);
    const daily = new DailyClassRooms('key', f.fn);
    const expiresAt = new Date('2027-01-13T02:30:00Z');
    expect(
      await daily.createToken({
        roomName: 'r',
        host: true,
        userName: 'Dr. Dieter',
        userId: 'u1',
        expiresAt,
      }),
    ).toBe('host');
    expect(
      await daily.createToken({
        roomName: 'r',
        host: false,
        userName: 'Tolu',
        userId: 'u2',
        expiresAt,
      }),
    ).toBe('member');
    const host = JSON.parse(f.calls[0]!.init!.body as string).properties;
    const member = JSON.parse(f.calls[1]!.init!.body as string).properties;
    expect(host).toMatchObject({
      is_owner: true,
      start_cloud_recording: true,
      auto_start_transcription: true,
    });
    expect(member.start_cloud_recording).toBeUndefined();
  });

  it('finds the finished recording and its download link', async () => {
    const f = fakeFetch([
      {
        body: {
          data: [
            { id: 'short', status: 'finished', duration: 60 },
            { id: 'main', status: 'finished', duration: 3500.4 },
            { id: 'live', status: 'in-progress' },
          ],
        },
      },
      { body: { download_link: 'https://dl/main.mp4' } },
      { body: { data: [] } },
      { body: {} },
      { body: {} },
    ]);
    const daily = new DailyClassRooms('key', f.fn);
    expect(await daily.finishedRecording('r')).toEqual({ id: 'main', durationSeconds: 3500 });
    expect(await daily.recordingLink('main')).toBe('https://dl/main.mp4');
    expect(await daily.finishedRecording('r')).toBeNull();
    expect(await daily.finishedRecording('r')).toBeNull();
    await expect(daily.recordingLink('x')).rejects.toBeInstanceOf(ClassRoomError);
  });

  it('downloads the transcript as text', async () => {
    const vtt =
      'WEBVTT\n\n00:00.000 --> 00:02.000\n<v Dr. Dieter>Welcome back.</v>\n\n00:02.000 --> 00:04.000\n<v Dr. Dieter>Tonight: cravings.</v>';
    const f = fakeFetch([
      { body: { data: [{ transcriptId: 't1', status: 't_finished' }] } },
      { body: { link: 'https://dl/t1.vtt' } },
      { text: vtt },
      { body: { data: [{ transcriptId: 't2', status: 't_in_progress' }] } },
      { body: { data: [{ transcriptId: 't3', status: 'finished' }] } },
      { body: {} },
      { body: { data: [{ transcriptId: 't4', status: 'finished' }] } },
      { body: { download_link: 'https://dl/t4.vtt' } },
      { status: 403, text: 'no' },
    ]);
    const daily = new DailyClassRooms('key', f.fn);
    expect(await daily.transcript('room-id')).toBe('Dr. Dieter: Welcome back. Tonight: cravings.');
    expect(await daily.transcript('room-id')).toBeNull();
    expect(await daily.transcript('room-id')).toBeNull();
    await expect(daily.transcript('room-id')).rejects.toBeInstanceOf(ClassRoomError);
  });
});

describe('vttToText', () => {
  it('keeps who said what, without timings', () => {
    const vtt = [
      'WEBVTT',
      '',
      'NOTE made by Daily',
      '',
      '1',
      '00:00.000 --> 00:01.000',
      'Tolu: Hi everyone',
      '',
      '00:01.000 --> 00:02.000',
      'just words',
      '',
      '00:02.000 --> 00:03.000',
      '<v.loud Ada>Hello</v>',
      '',
      '00:03.000 --> 00:04.000',
      '<v Ada><b></b></v>',
    ].join('\n');
    expect(vttToText(vtt)).toBe('Tolu: Hi everyone\njust words\nAda: Hello');
  });
});

describe('fake rooms', () => {
  it('pretends every class is recorded', async () => {
    const fake = new FakeClassRooms('http://localhost:8000');
    expect(await fake.finishedRecording('nope')).toBeNull();
    const made = await fake.createRoom(request);
    expect(made.url).toBe('http://localhost:8000/v1/coaching/dev-room/ryh-class-1');
    fake.recordingsReady = false;
    expect(await fake.transcript()).toBeNull();
  });
});
