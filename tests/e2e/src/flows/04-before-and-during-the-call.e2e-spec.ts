// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 4: Before and during the call — see docs/flows/04-before-and-during-the-call.md

describe('Flow 4: Before and during the call (Phase 1 \u00b7 Consulting)', () => {
  it.todo('refuses a join token before the join window opens');
  it.todo('records the AI-notes consent with a time stamp and version');
  it.todo("shows the patient in the physician's waiting room with device check and consent status");
  it.todo('admits the patient only by the assigned physician');
  it.todo('publishes a running-late estimate and offers a free reschedule');
  it.todo('saves in-call questions once per client-generated ID');
  it.todo('saves a shared card to the report');
  it.todo('stops recording within seconds when consent is revoked mid-call, and logs it');
  it.todo('never records when the client chose manual notes');
  it.todo('keeps the session open for the booked window after a disconnect');
});
