// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 1: Free assessment — see docs/flows/01-free-assessment.md

describe('Flow 1: Free assessment (Phase 1 \u00b7 Consulting)', () => {
  it.todo('starts an anonymous session and returns a session cookie');
  it.todo('saves each answer and resumes the session with saved answers after a refresh');
  it.todo('overwrites an answer when the same question is saved again (no duplicates)');
  it.todo('computes BMI from height and weight in metric and imperial units');
  it.todo(
    'scores 12 of 12 answers into the documented levels (Low 0\u20137, Mild 8\u201312, Moderate 13\u201320, High 21\u201332)',
  );
  it.todo('returns the six drivers and the recommended consultation type');
  it.todo('replays the same result for a retried submit with the same Idempotency-Key');
  it.todo('records the scoring rule version with the result');
  it.todo('links the session to the patient after payment and publishes assessment.completed');
  it.todo('rejects a second link of the same session to a different patient');
  it.todo('never logs answers (redaction check on captured logs)');
});
