// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 2: Book and pay for a consultation — see docs/flows/02-book-and-pay.md

describe('Flow 2: Book and pay for a consultation (Phase 1 \u00b7 Consulting)', () => {
  it.todo("lists open slots in the client's time zone");
  it.todo('holds a slot for 10 minutes and returns its expiry');
  it.todo('returns 409 slot_taken to a second client holding the same slot');
  it.todo('creates one order for a retried POST with the same Idempotency-Key');
  it.todo('returns 422 for the same Idempotency-Key with a different body');
  it.todo('creates the patient at payment, or reuses the existing patient by email');
  it.todo('rejects a webhook with a bad signature (400) and processes nothing');
  it.todo('processes a duplicated Stripe webhook exactly once');
  it.todo('processes a duplicated PayPal webhook exactly once');
  it.todo('confirms the booking, creates one video room and issues one $149 credit after payment');
  it.todo('sends exactly one confirmation email and one SMS per booking');
  it.todo('keeps the hold after a declined card and charges nothing');
  it.todo('releases the hold and cancels the order when the hold expires unpaid');
  it.todo('refunds automatically when payment arrives after the slot was taken');
  it.todo('never puts health data in the email, SMS or Stripe metadata');
});
