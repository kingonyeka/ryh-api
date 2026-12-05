<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 5: Report: AI draft to physician approval

Phase 1 · Consulting · Screens P2·31–32, GA·06, F11·B · Services: AI, Consultation, Files & Documents, Notifications, Audit

After the call the recording is transcribed (with consent) and drafted into a report by section with sources; a physician reviews, completes the checklist and signs; the patient gets it within 24 hours.

```mermaid
sequenceDiagram
    autonumber
    participant CO as Consultation
    participant MQ as Event bus
    participant AI as AI
    actor D as Physician
    participant FI as Files
    participant NO as Notifications
    actor P as Patient
    CO->>MQ: recording.ready
    MQ->>AI: transcribe (consent checked, key = session + job)
    AI->>AI: transcript with speaker labels
    AI->>MQ: report.drafted (sections + sources)
    MQ->>CO: store draft v1
    D->>CO: review sections, edit (logged)
    D->>CO: POST /reports/{id}/approve (checklist complete)
    CO->>FI: render PDF with reference number
    CO->>MQ: report.approved
    MQ->>NO: "your report is ready" (no contents)
    NO-->>P: email + in-app
    P->>CO: GET /reports/me
```

## Steps

1. Store the recording privately; transcribe only if consented.
2. Draft the report by section, each sentence tied to its transcript source; store model and prompt versions.
3. The physician reviews section by section and completes the checklist (no diagnosis language, no dosing or prescribing, no medication changes, safety note present, matches transcript).
4. Approve: sign (name, time, version), render the PDF with a reference number, publish to the patient's Reports.
5. Notify the patient without health details. Target: within 24 hours.

## Failure paths

- Transcription or AI fails: the physician writes the report by hand from the recording.
- Overdue drafts (past 24 hours) alert the care team.

## Automated tests

[`tests/e2e/src/flows/05-report-approval.e2e-spec.ts`](../../tests/e2e/src/flows/05-report-approval.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] transcribes only when the patient consented
- [ ] creates one transcription job per session despite duplicate recording.ready events
- [ ] drafts every report section with a transcript source
- [ ] stores the model and prompt version with the draft
- [ ] refuses approval until every section is reviewed and the checklist is complete
- [ ] logs every physician edit in the audit log
- [ ] signs the report and renders a PDF with a reference number
- [ ] sends one notification without report contents after approval
- [ ] hides drafts from the patient until approval
- [ ] lets only the assigned physician (reports:approve) approve
- [ ] alerts the care team when a draft is older than 24 hours
- [ ] lets the physician write the report by hand when AI fails
