// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 5: Report: AI draft to physician approval — see docs/flows/05-report-approval.md

describe('Flow 5: Report: AI draft to physician approval (Phase 1 \u00b7 Consulting)', () => {
  it.todo('transcribes only when the patient consented');
  it.todo('creates one transcription job per session despite duplicate recording.ready events');
  it.todo('drafts every report section with a transcript source');
  it.todo('stores the model and prompt version with the draft');
  it.todo('refuses approval until every section is reviewed and the checklist is complete');
  it.todo('logs every physician edit in the audit log');
  it.todo('signs the report and renders a PDF with a reference number');
  it.todo('sends one notification without report contents after approval');
  it.todo('hides drafts from the patient until approval');
  it.todo('lets only the assigned physician (reports:approve) approve');
  it.todo('alerts the care team when a draft is older than 24 hours');
  it.todo('lets the physician write the report by hand when AI fails');
});
