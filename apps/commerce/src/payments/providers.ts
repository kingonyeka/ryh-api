import { AppError } from '@ryh/http';
import type { CommerceConfig } from '../config';
import type { Currency, Provider } from '../db/schema';
import { FakeDriver } from './fake';
import { PaystackDriver } from './paystack';
import { StripeDriver } from './stripe';
import type { PaymentDriver } from './types';

/** Which driver takes which currency, and each driver by name (for webhooks). */
export class PaymentProviders {
  constructor(
    private readonly byCurrency: Partial<Record<Currency, PaymentDriver>>,
    private readonly byName: Partial<Record<Provider, PaymentDriver>>,
  ) {}

  /** Currencies members can pay in right now. */
  currencies(): Currency[] {
    return (Object.keys(this.byCurrency) as Currency[]).sort();
  }

  forCurrency(currency: Currency): PaymentDriver {
    const driver = this.byCurrency[currency];
    if (!driver) {
      throw new AppError(400, 'currency_not_supported', `Payments in ${currency} aren't available`);
    }
    return driver;
  }

  byProvider(provider: Provider): PaymentDriver | undefined {
    return this.byName[provider];
  }

  get fake(): FakeDriver | undefined {
    return this.byName.fake as FakeDriver | undefined;
  }
}

/** Builds the drivers from PAYMENT_PROVIDER_USD / _NGN and the keys. */
export function createProviders(
  config: Pick<
    CommerceConfig,
    | 'PAYMENT_PROVIDER_USD'
    | 'PAYMENT_PROVIDER_NGN'
    | 'STRIPE_SECRET_KEY'
    | 'STRIPE_WEBHOOK_SECRET'
    | 'PAYSTACK_SECRET_KEY'
    | 'PUBLIC_API_URL'
  >,
  fetchFn: typeof fetch = fetch,
): PaymentProviders {
  const byName: Partial<Record<Provider, PaymentDriver>> = {};
  const make = (name: Provider): PaymentDriver => {
    byName[name] ??=
      name === 'stripe'
        ? new StripeDriver(config.STRIPE_SECRET_KEY!, config.STRIPE_WEBHOOK_SECRET!, fetchFn)
        : name === 'paystack'
          ? new PaystackDriver(config.PAYSTACK_SECRET_KEY!, fetchFn)
          : new FakeDriver(config.PUBLIC_API_URL);
    return byName[name];
  };
  const byCurrency: Partial<Record<Currency, PaymentDriver>> = {};
  if (config.PAYMENT_PROVIDER_USD !== 'off') byCurrency.USD = make(config.PAYMENT_PROVIDER_USD);
  if (config.PAYMENT_PROVIDER_NGN !== 'off') byCurrency.NGN = make(config.PAYMENT_PROVIDER_NGN);
  return new PaymentProviders(byCurrency, byName);
}
