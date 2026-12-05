// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 6: Buy the 12-week program — see docs/flows/06-buy-the-program.md

describe('Flow 6: Buy the 12-week program (Phase 2 \u00b7 Coaching program)', () => {
  it.todo('plays free preview lessons without an enrolment');
  it.todo('blocks checkout when any safety answer is yes and publishes safety.flagged');
  it.todo('applies an unexpired $149 credit once');
  it.todo('does not apply an expired credit');
  it.todo('prevents the same credit being used in two checkouts at once');
  it.todo('releases the credit reservation after a failed payment or 30 minutes');
  it.todo('charges an instalment plan once per instalment');
  it.todo('activates one enrolment per paid order and unlocks week 1 immediately');
  it.todo('sends one receipt per order');
});
