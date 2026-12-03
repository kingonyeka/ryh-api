import { Router } from 'express';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { notFound } from '@ryh/http';
import { payments, type CommerceSchema } from '../../db/schema';
import type { FakeDriver } from '../../payments/fake';
import { formatMoney } from '../../shared/money';
import type { PaymentSyncService } from '../payments/payment-sync.service';

/**
 * The fake provider's "checkout page" (local, tests, staging before real keys). It shows the
 * amount with Pay and Fail buttons; either one updates the payment like a real webhook would,
 * then sends the browser back to the app. Only mounted when a currency uses the fake provider.
 */
export function fakeCheckoutRouter(
  db: NodePgDatabase<CommerceSchema>,
  fake: FakeDriver,
  sync: PaymentSyncService,
  appUrl: string,
): Router {
  const router = Router();

  const find = async (reference: string) => {
    const payment = await db.query.payments.findFirst({
      where: eq(payments.reference, reference),
    });
    if (!payment || payment.provider !== 'fake')
      throw notFound('Unknown checkout', 'checkout_not_found');
    return payment;
  };

  router.get('/v1/dev/checkout/:reference', async (req, res) => {
    const payment = await find(String(req.params.reference));
    const amount = formatMoney(payment.amount, payment.currency);
    const ref = encodeURIComponent(payment.reference);
    res.type('html')
      .send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Test checkout</title>
<style>body{font-family:Arial,sans-serif;max-width:420px;margin:60px auto;padding:0 20px;color:#1f1d3a}
button{font-size:16px;padding:12px 20px;margin:8px 8px 0 0;border-radius:8px;border:0;cursor:pointer}
.pay{background:#4b3fd1;color:#fff}.fail{background:#eee}</style></head><body>
<h2>Test checkout</h2><p>No real money moves here.</p>
<p><strong>${amount}</strong> · ${payment.status}</p>
<form method="post" action="${ref}/pay" style="display:inline"><button class="pay">Pay ${amount}</button></form>
<form method="post" action="${ref}/fail" style="display:inline"><button class="fail">Card declined</button></form>
</body></html>`);
  });

  for (const action of ['pay', 'fail'] as const) {
    router.post(`/v1/dev/checkout/:reference/${action}`, async (req, res) => {
      const payment = await find(String(req.params.reference));
      fake.outcomes.set(
        payment.reference,
        action === 'pay'
          ? {
              status: 'succeeded',
              providerPaymentId: `fake_pi_${payment.reference}`,
              amount: payment.amount,
              currency: payment.currency,
            }
          : { status: 'failed', reason: 'Card declined (test)' },
      );
      await sync.check(payment);
      const page = action === 'pay' ? 'complete' : 'cancelled';
      res.redirect(303, `${appUrl}/checkout/${page}?order=${payment.orderId}`);
    });
  }
  return router;
}
