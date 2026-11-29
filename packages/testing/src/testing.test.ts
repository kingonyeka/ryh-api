import { createTestAuth, silentLogger } from './index';

describe('@ryh/testing', () => {
  const auth = createTestAuth();

  it('signs tokens the matching verifier accepts', async () => {
    const principal = await auth.verifier.verify(
      auth.tokenFor({ type: 'staff', permissions: ['orders:refund'], sessionId: 's1' }),
    );
    expect(principal).toMatchObject({ id: 'staff-test-id', type: 'staff', sessionId: 's1' });
    expect(principal.permissions.has('orders:refund')).toBe(true);
  });

  it('builds a bearer header with a custom id', async () => {
    const { authorization } = auth.header({ type: 'client', id: 'client-42' });
    expect(authorization).toMatch(/^Bearer /);
    const principal = await auth.verifier.verify(authorization.slice('Bearer '.length));
    expect(principal.id).toBe('client-42');
    expect(principal.sessionId).toBeUndefined();
  });

  it('provides a silent logger', () => {
    expect(silentLogger().level).toBe('silent');
  });
});
