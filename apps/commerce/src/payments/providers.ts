import { AppError } from '@ryh/http';
import type { CommerceConfig } from '../config';
import type { Currency, Provider } from '../db/schema';
import { FakeDriver } from './fake';
import { PaystackDriver } from './paystack';
import { StripeDriver } from './stripe';
import type { PaymentDriver } from './types';

/** Where a member in a country pays: their Paystack currency, or USD (Stripe) for everyone else. */
export interface Route {
  country: string | null;
  currency: Currency;
  provider: Provider;
}

/** Which driver takes which currency, and each driver by name (for webhooks). */
export class PaymentProviders {
  constructor(
    private readonly byCurrency: Partial<Record<Currency, PaymentDriver>>,
    private readonly byName: Partial<Record<Provider, PaymentDriver>>,
    /** Country → its Paystack currency (PAYSTACK_COUNTRIES). */
    private readonly paystackCountries: Record<string, Currency> = {},
    /** What the app needs to mount Stripe's embedded form. */
    readonly stripePublishableKey: string | null = null,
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

  /**
   * The currencies to try for a country, best first: its Paystack currency (when switched on),
   * then USD. The caller picks the first one the product has a price in.
   */
  currenciesFor(country: string | null | undefined): Currency[] {
    const local = country ? this.paystackCountries[country.toUpperCase()] : undefined;
    return [local, 'USD' as const].filter(
      (c): c is Currency => c !== undefined && this.byCurrency[c] !== undefined,
    );
  }

  route(country: string | null | undefined, currency: Currency): Route {
    return {
      country: country ? country.toUpperCase() : null,
      currency,
      provider: this.forCurrency(currency).name,
    };
  }

  byProvider(provider: Provider): PaymentDriver | undefined {
    return this.byName[provider];
  }

  get fake(): FakeDriver | undefined {
    return this.byName.fake as FakeDriver | undefined;
  }
}

/** Builds the drivers from PAYMENT_PROVIDER_USD / _NGN, PAYSTACK_COUNTRIES and the keys. */
export function createProviders(
  config: Pick<
    CommerceConfig,
    | 'PAYMENT_PROVIDER_USD'
    | 'PAYMENT_PROVIDER_NGN'
    | 'STRIPE_SECRET_KEY'
    | 'STRIPE_WEBHOOK_SECRET'
    | 'PAYSTACK_SECRET_KEY'
    | 'PUBLIC_API_URL'
  > &
    Partial<
      Pick<CommerceConfig, 'PAYSTACK_COUNTRIES' | 'STRIPE_PUBLISHABLE_KEY' | 'STRIPE_CHECKOUT_UI'>
    >,
  fetchFn: typeof fetch = fetch,
): PaymentProviders {
  const byName: Partial<Record<Provider, PaymentDriver>> = {};
  const make = (name: Provider): PaymentDriver => {
    byName[name] ??=
      name === 'stripe'
        ? new StripeDriver(
            config.STRIPE_SECRET_KEY!,
            config.STRIPE_WEBHOOK_SECRET!,
            fetchFn,
            Date.now,
            config.STRIPE_CHECKOUT_UI ?? 'embedded_page',
          )
        : name === 'paystack'
          ? new PaystackDriver(config.PAYSTACK_SECRET_KEY!, fetchFn)
          : new FakeDriver(config.PUBLIC_API_URL);
    return byName[name];
  };
  const byCurrency: Partial<Record<Currency, PaymentDriver>> = {};
  if (config.PAYMENT_PROVIDER_USD !== 'off') byCurrency.USD = make(config.PAYMENT_PROVIDER_USD);
  const countries = config.PAYSTACK_COUNTRIES ?? { NG: 'NGN' };
  if (config.PAYMENT_PROVIDER_NGN !== 'off') {
    // NGN always; GHS/KES/ZAR when a country uses them.
    for (const currency of new Set<Currency>(['NGN', ...Object.values(countries)])) {
      byCurrency[currency] = make(config.PAYMENT_PROVIDER_NGN);
    }
  }
  const stripeEmbedded =
    config.PAYMENT_PROVIDER_USD === 'stripe' &&
    (config.STRIPE_CHECKOUT_UI ?? 'embedded_page') === 'embedded_page';
  return new PaymentProviders(
    byCurrency,
    byName,
    countries,
    stripeEmbedded ? (config.STRIPE_PUBLISHABLE_KEY ?? null) : null,
  );
}
