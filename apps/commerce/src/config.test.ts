import { loadCommerceConfig } from './config';
import { commerceDatabaseUrl, createContainer } from './container';

const validEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  COMMERCE_DATABASE_URL: 'postgres://commerce_svc:commerce_dev@localhost:5432/commerce',
  JWT_ISSUER: 'http://localhost:3001',
  JWT_AUDIENCE: 'ryh-api',
  IDENTITY_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  APP_URL: 'http://localhost:3000',
  PAYMENT_PROVIDER_USD: 'fake',
  PAYMENT_PROVIDER_NGN: 'fake',
};

describe('commerce config', () => {
  it('loads local settings with defaults', () => {
    const config = loadCommerceConfig(validEnv);
    expect(config).toMatchObject({
      PORT: 3003,
      CHECKOUT_EXPIRY_MINUTES: 30,
      INSTALLMENT_INTERVAL_DAYS: 30,
      PUBLIC_API_URL: 'http://localhost:8000',
    });
  });

  it('needs the keys of the providers in use', () => {
    expect(() => loadCommerceConfig({ ...validEnv, PAYMENT_PROVIDER_USD: 'stripe' })).toThrow(
      /STRIPE_SECRET_KEY[\s\S]*STRIPE_WEBHOOK_SECRET/,
    );
    expect(() => loadCommerceConfig({ ...validEnv, PAYMENT_PROVIDER_NGN: 'paystack' })).toThrow(
      /PAYSTACK_SECRET_KEY/,
    );
    expect(
      loadCommerceConfig({
        ...validEnv,
        PAYMENT_PROVIDER_USD: 'stripe',
        STRIPE_SECRET_KEY: 'sk_test_x',
        STRIPE_WEBHOOK_SECRET: 'whsec_x',
        STRIPE_PUBLISHABLE_KEY: 'pk_test_x',
        PAYMENT_PROVIDER_NGN: 'off',
      }).PAYMENT_PROVIDER_NGN,
    ).toBe('off');
    expect(() => loadCommerceConfig({ ...validEnv, CHECKOUT_EXPIRY_MINUTES: '10' })).toThrow(
      /CHECKOUT_EXPIRY_MINUTES/,
    );
  });

  it('refuses the fake provider in production unless allowed', () => {
    expect(() => loadCommerceConfig({ ...validEnv, NODE_ENV: 'production' })).toThrow(
      /ALLOW_FAKE_PAYMENTS/,
    );
    expect(
      loadCommerceConfig({ ...validEnv, NODE_ENV: 'production', ALLOW_FAKE_PAYMENTS: 'true' })
        .ALLOW_FAKE_PAYMENTS,
    ).toBe(true);
  });

  it('points at another database on the same server, and builds the container', async () => {
    const config = loadCommerceConfig({
      ...validEnv,
      COMMERCE_DATABASE_URL: 'postgres://u:p@db:5432/identity',
      COMMERCE_DATABASE_NAME: 'commerce',
    });
    expect(commerceDatabaseUrl(config)).toBe('postgres://u:p@db:5432/commerce');
    const container = createContainer(loadCommerceConfig(validEnv));
    expect(container.providers.currencies()).toEqual(['NGN', 'USD']);
    await container.database.close();
  });
});
