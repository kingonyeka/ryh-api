<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 13: Publish course content

Phase 2 · Coaching program · Screens GA·09, GA·14, AD·10–11 · Services: Media & Streaming, Learning, Identity & Access, Audit

Upload, transcode, AI-drafted captions reviewed by a person, submit for clinical review, Super admin approval, publish; a new video version replaces the live one only on publish.

```mermaid
sequenceDiagram
    autonumber
    actor E as Course editor
    actor D as Physician
    actor A as Super admin
    participant ME as Media
    participant LE as Learning
    participant AU as Audit
    E->>ME: POST /uploads (up to 4 GB)
    ME-->>E: media.ready, captions.drafted
    E->>ME: PUT reviewed captions
    E->>LE: POST /content/{id}/submit
    D->>LE: clinical review checklist
    A->>LE: POST /content/{id}/publish
    LE->>ME: swap live version
    LE->>AU: every step recorded
```

## Steps

1. Upload; Media transcodes and drafts captions and a transcript for a person to review.
2. Submit for approval; a physician completes the clinical review; a Super admin approves.
3. Publish: students see it at once; a new video version replaces the live one only now.

## Failure paths

- A failed transcode leaves the live version untouched.

## Automated tests

[`tests/e2e/src/flows/13-publish-course-content.e2e-spec.ts`](../../tests/e2e/src/flows/13-publish-course-content.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] requires courses:edit to upload and courses:publish to publish
- [ ] keeps the live video until the new version is published
- [ ] refuses to publish without clinical review
- [ ] publishes a version once for a retried request
- [ ] records every step in the audit log
