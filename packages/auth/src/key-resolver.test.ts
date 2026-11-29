import { createTokenSigner, generateSigningKey, remoteJwks, staticKeys } from './index';

const make = (kid: string) =>
  createTokenSigner({
    privateKeyPem: generateSigningKey().privateKeyPem,
    kid,
    issuer: 'i',
    audience: 'a',
  });

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

describe('staticKeys', () => {
  it('ignores keys that are not ES256 signing keys', async () => {
    const jwk = make('k1').jwks().keys[0]!;
    const resolve = staticKeys({ keys: [{ ...jwk, use: 'enc' } as never] });
    expect(await resolve('k1')).toBeUndefined();
  });
});

describe('remoteJwks', () => {
  afterEach(() => jest.useRealTimers());

  it('fetches once and serves later lookups from cache', async () => {
    const fetchFn = jest.fn(() => jsonResponse(make('k1').jwks()));
    const resolve = remoteJwks({ url: 'http://identity/jwks', fetchFn });
    expect(await resolve('k1')).toBeDefined();
    expect(await resolve('k1')).toBeDefined();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('shares one fetch between concurrent lookups', async () => {
    const fetchFn = jest.fn(() => jsonResponse(make('k1').jwks()));
    const resolve = remoteJwks({ url: 'http://identity/jwks', fetchFn });
    await Promise.all([resolve('k1'), resolve('k1'), resolve('k1')]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('refreshes for an unknown kid after a rotation, but not during the cooldown', async () => {
    jest.useFakeTimers({ now: 0, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let current = make('k1').jwks();
    const fetchFn = jest.fn(() => jsonResponse(current));
    const resolve = remoteJwks({ url: 'http://identity/jwks', fetchFn, cooldownMs: 30_000 });

    await resolve('k1');
    current = make('k2').jwks();

    jest.setSystemTime(10_000);
    expect(await resolve('k2')).toBeUndefined(); // within cooldown: no new fetch
    expect(fetchFn).toHaveBeenCalledTimes(1);

    jest.setSystemTime(40_000);
    expect(await resolve('k2')).toBeDefined(); // rotated key picked up
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('keeps cached keys when identity is briefly down', async () => {
    jest.useFakeTimers({ now: 0, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const fetchFn = jest
      .fn()
      .mockImplementationOnce(() => jsonResponse(make('k1').jwks()))
      .mockImplementation(() => jsonResponse({}, 503));
    const resolve = remoteJwks({ url: 'http://identity/jwks', fetchFn, cacheTtlMs: 1_000 });

    await resolve('k1');
    jest.setSystemTime(5_000);
    expect(await resolve('k1')).toBeDefined();
  });

  it('fails when the first fetch fails, and tolerates a body without keys', async () => {
    const failing = remoteJwks({ url: 'u', fetchFn: () => jsonResponse({}, 500) });
    await expect(failing('k1')).rejects.toThrow(/500/);

    const empty = remoteJwks({ url: 'u', fetchFn: () => jsonResponse({ nope: true }) });
    expect(await empty('k1')).toBeUndefined();
  });
});
