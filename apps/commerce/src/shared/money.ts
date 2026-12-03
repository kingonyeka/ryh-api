/**
 * Splits a total into `parts` whole amounts that add up exactly. Any leftover cents go on the
 * first part, so later payments are equal: 10000 in 3 → [3334, 3333, 3333].
 */
export function splitAmount(total: number, parts: number): number[] {
  if (!Number.isInteger(total) || total < 0) throw new Error('total must be a whole amount');
  if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be at least 1');
  const base = Math.floor(total / parts);
  return Array.from({ length: parts }, (_, i) => (i === 0 ? total - base * (parts - 1) : base));
}

const DECIMALS = { USD: 2, NGN: 2, GHS: 2, KES: 2, ZAR: 2 } as const;

/**
 * The smallest charge the providers accept (Stripe: $0.50; Paystack: about ₦50 / GH₵1 / KSh50 /
 * R5, with a margin). A credit never brings a payment below this.
 */
export const MIN_CHARGE = { USD: 50, NGN: 10_000, GHS: 100, KES: 5_000, ZAR: 500 } as const;

/** 123456 USD → "$1,234.56"; 500000 NGN → "₦5,000.00". */
export function formatMoney(amount: number, currency: keyof typeof DECIMALS): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).format(amount / 10 ** DECIMALS[currency]);
}

export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
