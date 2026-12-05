// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 10: Reschedule and cancel — see docs/flows/10-reschedule-and-cancel.md

describe('Flow 10: Reschedule and cancel (Phase 1 \u00b7 Consulting)', () => {
  it.todo('keeps the original booking when the new slot cannot be confirmed');
  it.todo('releases the old slot only after the new one is confirmed');
  it.todo('applies the reschedule once for a retried request');
  it.todo('rejects a reschedule with a stale booking version (409)');
  it.todo('cancels free of charge more than 24 hours before');
  it.todo('applies the inside-24-hours policy');
  it.todo('sends updated calendar files to client and physician');
});
