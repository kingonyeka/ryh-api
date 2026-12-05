"""Source of truth for the 15 end-to-end flows.

Generates, for each flow:
  docs/flows/NN-<slug>.md                 steps, failure paths, sequence diagram, test link
  tests/e2e/src/flows/NN-<slug>.e2e-spec.ts   one test per scenario (it.todo until built)

Run: python3 tools/generators/flows/flows.py
Edit a flow here, never in the generated files.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]

FLOWS = [
    {
        "n": 1, "slug": "free-assessment", "title": "Free assessment", "phase": 1,
        "screens": "P2·01–P2·10B",
        "services": ["Assessment", "Catalogue & Pricing", "Client Profile"],
        "summary": "An anonymous visitor answers the assessment, gets a scored Metabolic-Weight Profile and a recommended consultation. Answers autosave and are linked to the patient after payment.",
        "diagram": """sequenceDiagram
    autonumber
    actor V as Visitor
    participant GW as API gateway
    participant AS as Assessment
    participant CA as Catalogue
    participant MQ as Event bus
    participant CP as Client Profile
    V->>GW: POST /v1/assessments (Idempotency-Key)
    GW->>AS: create anonymous session
    AS-->>V: 201 + session cookie
    loop each question
        V->>AS: PUT /current/answers/{questionId}
        AS-->>V: 200 saved (upsert)
    end
    V->>AS: POST /current/submit
    AS->>AS: score with current rule version (of 32, level, six drivers)
    AS->>CA: GET consultation types
    AS-->>V: 200 profile + recommended consultation
    Note over AS,CP: after payment (flow 2)
    AS->>MQ: assessment.completed (IDs only)
    MQ->>CP: link answers to the patient""",
        "steps": [
            "Start an anonymous session; the token is an HttpOnly cookie valid 7 days.",
            "Save each answer as it is given (upsert by question), so nothing is lost on refresh.",
            "Submit: score with the current rule version and return level, drivers, readiness and the recommended consultation.",
            "After payment, link the session to the patient and publish `assessment.completed`.",
        ],
        "failures": [
            "Abandoned sessions are deleted after 30 days.",
            "Skipping the assessment is allowed; the booking then carries no answers.",
        ],
        "tests": [
            "starts an anonymous session and returns a session cookie",
            "saves each answer and resumes the session with saved answers after a refresh",
            "overwrites an answer when the same question is saved again (no duplicates)",
            "computes BMI from height and weight in metric and imperial units",
            "scores 12 of 12 answers into the documented levels (Low 0–7, Mild 8–12, Moderate 13–20, High 21–32)",
            "returns the six drivers and the recommended consultation type",
            "replays the same result for a retried submit with the same Idempotency-Key",
            "records the scoring rule version with the result",
            "links the session to the patient after payment and publishes assessment.completed",
            "rejects a second link of the same session to a different patient",
            "never logs answers (redaction check on captured logs)",
        ],
    },
    {
        "n": 2, "slug": "book-and-pay", "title": "Book and pay for a consultation", "phase": 1,
        "screens": "P2·11–P2·14, P2·49–50",
        "services": ["Scheduling & Booking", "Identity & Access", "Orders & Checkout", "Payments", "Consultation", "Notifications"],
        "summary": "The client holds a slot for 10 minutes, enters details, pays by card, Apple Pay, Google Pay or PayPal; the provider webhook confirms payment and the booking, consultation room, credit and confirmation email follow.",
        "diagram": """sequenceDiagram
    autonumber
    actor C as Client
    participant SC as Scheduling
    participant ID as Identity
    participant OR as Orders
    participant PA as Payments
    participant ST as Stripe / PayPal
    participant MQ as Event bus
    participant CO as Consultation
    participant NO as Notifications
    C->>SC: POST /v1/scheduling/holds (Idempotency-Key)
    SC-->>C: 201 hold, expiresAt = now + 10 min
    C->>OR: POST /v1/orders (holdId, details, Idempotency-Key)
    OR->>ID: find or create patient by email
    OR->>PA: create payment (key = order ID)
    PA->>ST: PaymentIntent / PayPal order (provider idempotency key)
    PA-->>C: client secret / approval URL
    C->>ST: pay (3-D Secure if asked)
    ST->>PA: webhook (signed)
    PA->>PA: verify signature, store event ID once
    PA->>MQ: payment.succeeded
    MQ->>OR: mark paid (pending to paid only)
    OR->>MQ: order.paid, credit.issued
    MQ->>SC: confirm booking from hold
    SC->>MQ: booking.confirmed
    MQ->>CO: prepare consultation room (key = booking ID)
    MQ->>NO: confirmation email + SMS, schedule reminders""",
        "steps": [
            "Hold the slot for 10 minutes; the countdown reads the server's expiry.",
            "Create the order with the client's Idempotency-Key; find or create the patient by email.",
            "Create the payment with the order ID as the provider idempotency key.",
            "The signed webhook confirms payment; Orders marks the order paid and issues the $149 credit if the type is credited.",
            "Scheduling confirms the booking; Consultation prepares the room; Notifications sends the booking email with a 24-hour sign-in link, an SMS and a calendar file.",
        ],
        "failures": [
            "Slot just taken: offer the next free slots (P2·49).",
            "Card declined: nothing charged, the hold stays, the client retries or changes method (P2·50).",
            "Payment confirmed after the hold expired: re-check the slot, then confirm, offer a new time or refund automatically.",
        ],
        "tests": [
            "lists open slots in the client's time zone",
            "holds a slot for 10 minutes and returns its expiry",
            "returns 409 slot_taken to a second client holding the same slot",
            "creates one order for a retried POST with the same Idempotency-Key",
            "returns 422 for the same Idempotency-Key with a different body",
            "creates the patient at payment, or reuses the existing patient by email",
            "rejects a webhook with a bad signature (400) and processes nothing",
            "processes a duplicated Stripe webhook exactly once",
            "processes a duplicated PayPal webhook exactly once",
            "confirms the booking, creates one video room and issues one $149 credit after payment",
            "sends exactly one confirmation email and one SMS per booking",
            "keeps the hold after a declined card and charges nothing",
            "releases the hold and cancels the order when the hold expires unpaid",
            "refunds automatically when payment arrives after the slot was taken",
            "never puts health data in the email, SMS or Stripe metadata",
        ],
    },
    {
        "n": 3, "slug": "sign-in", "title": "Sign in", "phase": 0,
        "screens": "P2·15–16, P2·51, LG·01–05, AD·L1–L3",
        "services": ["Identity & Access", "Notifications"],
        "summary": "Patients sign in without a password: a one-time email link, then a 6-digit SMS code. Staff sign in by invitation with an email code and lock out after 5 wrong codes.",
        "diagram": """sequenceDiagram
    autonumber
    actor P as Patient
    participant ID as Identity
    participant NO as Notifications
    participant TW as Twilio Verify
    P->>ID: POST /v1/auth/patients/magic-links {email}
    ID->>ID: same response whether or not the account exists
    ID->>NO: send link (15 min, single use, device shown)
    NO-->>P: email
    P->>ID: POST /magic-links/verify {token}
    ID->>ID: hash lookup, mark used, pending session
    ID->>TW: send 6-digit code
    TW-->>P: SMS
    P->>ID: POST /sms-codes/verify {code}
    ID-->>P: 200 + access cookie (15 min) + refresh cookie (rotating)
    Note over P,ID: staff: email code, 5 wrong codes lock sign-in and alert the Super admin""",
        "steps": [
            "Patient enters email; Identity emails a single-use link valid 15 minutes (24 hours for the booking email), showing the requesting device.",
            "Opening the link creates a pending session and sends a 6-digit SMS code.",
            "A correct code starts the session: short-lived access token and a rotating refresh token, both in HttpOnly cookies.",
            "Staff: invite-only; work email, then a 6-digit email code; 5 wrong codes lock sign-in and alert the Super admin.",
        ],
        "failures": [
            "Used or expired link: \"link expired\" with a new-link button or a code instead (P2·51).",
            "Unknown email: \"no account found\" only on the sign-in screen, never in an email.",
            "Too many requests per email, phone or IP: 429 with Retry-After (stops SMS pumping).",
        ],
        "tests": [
            "returns the same 202 response for known and unknown emails",
            "emails a single-use link that expires after 15 minutes",
            "rejects a link used a second time with link_expired",
            "rejects an expired link with link_expired",
            "sends an SMS code after a valid link and starts the session after a valid code",
            "rejects a wrong SMS code and locks after 5 attempts",
            "rate-limits link and code requests per email, phone and IP",
            "rotates the refresh token on every use and rejects a reused refresh token (revokes the session)",
            "signs out and revokes the session",
            "publishes the JWKS and issues RS256 tokens other services accept",
            "lets an invited staff member sign in with an email code",
            "locks staff sign-in after 5 wrong codes and alerts the Super admin",
            "refuses staff sign-in for an email that was never invited",
            "never logs tokens, codes or email addresses",
        ],
    },
    {
        "n": 4, "slug": "before-and-during-the-call", "title": "Before and during the call", "phase": 1,
        "screens": "P2·20–30",
        "services": ["Consultation", "Client Profile", "Scheduling & Booking"],
        "summary": "Consent, device check, waiting room, admit, running-late notices, questions and shared cards in the call, consent switched off mid-call, reconnect and audio-only fallback.",
        "diagram": """sequenceDiagram
    autonumber
    actor C as Client
    actor D as Physician
    participant CP as Client Profile
    participant CO as Consultation
    participant SC as Scheduling
    C->>CP: POST consents (AI notes yes or no, time-stamped)
    C->>CO: join call inside join window (10 min before)
    C->>CO: POST /{sessionId}/waiting-room
    CO-->>D: waiting room: device check, AI consent, assessment
    opt doctor running late
        D->>SC: POST running-late
        SC-->>C: new estimate, free reschedule offered
    end
    D->>CO: POST /{sessionId}/admit
    C->>CO: POST questions (live)
    D->>CO: POST cards ("Your BMI"), saved to report
    opt client switches AI notes off
        C->>CP: revoke consent
        CP-->>CO: consent.revoked, recording stops at once
    end""",
        "steps": [
            "The join link opens 10 minutes before the start.",
            "The client chooses AI-assisted or manual notes; the choice is stored with a time stamp.",
            "Waiting room until the physician admits; running-late updates offer a free reschedule.",
            "Questions, raised hands and shared cards go over our real-time channel and are saved to the session.",
            "Recording and AI notes run only with consent; switching either off stops it at once and is logged.",
        ],
        "failures": [
            "Poor connection: automatic reconnect or audio only; the session stays open for the booked window.",
        ],
        "tests": [
            "refuses a join token before the join window opens",
            "records the AI-notes consent with a time stamp and version",
            "shows the patient in the physician's waiting room with device check and consent status",
            "admits the patient only by the assigned physician",
            "publishes a running-late estimate and offers a free reschedule",
            "saves in-call questions once per client-generated ID",
            "saves a shared card to the report",
            "stops recording within seconds when consent is revoked mid-call, and logs it",
            "never records when the client chose manual notes",
            "keeps the session open for the booked window after a disconnect",
        ],
    },
    {
        "n": 5, "slug": "report-approval", "title": "Report: AI draft to physician approval", "phase": 1,
        "screens": "P2·31–32, GA·06, F11·B",
        "services": ["AI", "Consultation", "Files & Documents", "Notifications", "Audit"],
        "summary": "After the call the recording is transcribed (with consent) and drafted into a report by section with sources; a physician reviews, completes the checklist and signs; the patient gets it within 24 hours.",
        "diagram": """sequenceDiagram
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
    P->>CO: GET /reports/me""",
        "steps": [
            "Store the recording privately; transcribe only if consented.",
            "Draft the report by section, each sentence tied to its transcript source; store model and prompt versions.",
            "The physician reviews section by section and completes the checklist (no diagnosis language, no dosing or prescribing, no medication changes, safety note present, matches transcript).",
            "Approve: sign (name, time, version), render the PDF with a reference number, publish to the patient's Reports.",
            "Notify the patient without health details. Target: within 24 hours.",
        ],
        "failures": [
            "Transcription or AI fails: the physician writes the report by hand from the recording.",
            "Overdue drafts (past 24 hours) alert the care team.",
        ],
        "tests": [
            "transcribes only when the patient consented",
            "creates one transcription job per session despite duplicate recording.ready events",
            "drafts every report section with a transcript source",
            "stores the model and prompt version with the draft",
            "refuses approval until every section is reviewed and the checklist is complete",
            "logs every physician edit in the audit log",
            "signs the report and renders a PDF with a reference number",
            "sends one notification without report contents after approval",
            "hides drafts from the patient until approval",
            "lets only the assigned physician (reports:approve) approve",
            "alerts the care team when a draft is older than 24 hours",
            "lets the physician write the report by hand when AI fails",
        ],
    },
    {
        "n": 6, "slug": "buy-the-program", "title": "Buy the 12-week program", "phase": 2,
        "screens": "P2·46, PC·01–12",
        "services": ["Assessment", "Orders & Checkout", "Payments", "Learning", "Notifications"],
        "summary": "Free previews, a 4-question safety check that can block checkout, the $149 credit applied when signed in, payment in full or by instalments, enrolment with week 1 unlocked now.",
        "diagram": """sequenceDiagram
    autonumber
    actor C as Client
    participant LE as Learning
    participant AS as Assessment
    participant OR as Orders
    participant PA as Payments
    participant MQ as Event bus
    C->>LE: GET course page, play free previews
    C->>AS: POST /safety-checks (4 yes/no)
    alt any yes
        AS-->>C: blocked: book a consultation or message the care team
        AS->>MQ: safety.flagged
    else all no
        C->>OR: POST /orders (program, Idempotency-Key)
        OR->>OR: reserve unexpired $149 credit (credit + order unique)
        OR->>PA: payment in full or instalment plan
        PA->>MQ: payment.succeeded
        MQ->>OR: credit spent, receipt issued
        OR->>MQ: order.paid
        MQ->>LE: activate enrolment, unlock week 1
    end""",
        "steps": [
            "Free previews play without purchase.",
            "Safety check: any yes blocks checkout and routes to a consultation or the care team.",
            "Signed-in clients see their unexpired $149 credit and saved card.",
            "Orders reserves the credit, Payments takes payment (full or instalments), Orders marks the credit spent and issues the receipt.",
            "Learning activates the enrolment: week 1 now, the rest every Monday; the welcome setup stores learning days, reminder time and channel.",
        ],
        "failures": [
            "Payment fails or checkout is abandoned for 30 minutes: the credit reservation is released.",
        ],
        "tests": [
            "plays free preview lessons without an enrolment",
            "blocks checkout when any safety answer is yes and publishes safety.flagged",
            "applies an unexpired $149 credit once",
            "does not apply an expired credit",
            "prevents the same credit being used in two checkouts at once",
            "releases the credit reservation after a failed payment or 30 minutes",
            "charges an instalment plan once per instalment",
            "activates one enrolment per paid order and unlocks week 1 immediately",
            "sends one receipt per order",
        ],
    },
    {
        "n": 7, "slug": "buy-a-course", "title": "Buy a self-paced course", "phase": 2,
        "screens": "L·A1–L·A4",
        "services": ["Catalogue & Pricing", "Orders & Checkout", "Payments", "Learning"],
        "summary": "Free first lessons, promo code and tax at checkout, lifetime access, resume where the preview ended.",
        "diagram": """sequenceDiagram
    autonumber
    actor C as Client
    participant LE as Learning
    participant CA as Catalogue
    participant OR as Orders
    participant PA as Payments
    C->>LE: watch free lessons (progress kept)
    C->>CA: POST /promo-codes/validate
    C->>OR: POST /orders (course, promo, Idempotency-Key)
    OR->>OR: tax line
    OR->>PA: payment
    PA-->>OR: payment.succeeded
    OR-->>LE: order.paid
    LE-->>C: lifetime access, resume at next lesson""",
        "steps": [
            "Every course opens with free lessons; progress on them is kept.",
            "Checkout applies a promo code and tax, then payment.",
            "On success the course unlocks for life and the client resumes where the preview ended.",
        ],
        "failures": ["An invalid or expired promo code is rejected before payment."],
        "tests": [
            "keeps preview progress after purchase",
            "applies a valid promo code once and rejects an expired one",
            "adds the tax line to the order",
            "unlocks lifetime access after payment",
            "resumes at the first unwatched lesson",
        ],
    },
    {
        "n": 8, "slug": "weekly-unlock-and-engagement", "title": "Weekly unlock, reminders and engagement", "phase": 2,
        "screens": "Learning Module page, PC·11, LA·07, LA·10",
        "services": ["Learning", "Notifications", "Messaging"],
        "summary": "Every Monday in the learner's time zone the next week unlocks; reminders go on the learner's days and channel; quizzes, habits and daily cards update streaks and badges; 100% issues a certificate.",
        "diagram": """sequenceDiagram
    autonumber
    participant CRON as Scheduler (Monday 00:00 local)
    participant LE as Learning
    participant MQ as Event bus
    participant NO as Notifications
    participant ME as Messaging
    actor L as Learner
    CRON->>LE: unlock next week (key = enrolment + week)
    LE->>MQ: week.unlocked
    MQ->>NO: reminder on chosen days, time, channel
    NO-->>L: "Week 6 is ready"
    L->>LE: lessons, quiz, habit log, daily card
    LE->>LE: streaks, points, badges (once per item per day)
    LE->>ME: scripted coach check-in
    L->>LE: 100% complete
    LE-->>L: numbered certificate PDF + 90-day roadmap""",
        "steps": [
            "Every Monday 00:00 in the learner's time zone, unlock the next week (key: enrolment + week).",
            "Send reminders on the learner's chosen days and time, by their channel.",
            "Lessons, quizzes, habits and daily cards update streaks, points and badges.",
            "At 100%, issue a numbered certificate and the 90-day roadmap.",
        ],
        "failures": ["A rerun of the unlock job unlocks nothing twice."],
        "tests": [
            "unlocks the next week at Monday 00:00 in the learner's time zone",
            "unlocks nothing twice when the job runs again",
            "sends reminders only on the learner's chosen days and channel",
            "counts a habit log once per day",
            "never lets lesson progress go backwards",
            "issues one numbered certificate at 100%",
        ],
    },
    {
        "n": 9, "slug": "weight-and-check-ins", "title": "Weight logging, weekly check-in and symptom alerts", "phase": 3,
        "screens": "WJ·01–06, P2·47–48",
        "services": ["Health Tracking", "Messaging", "Notifications"],
        "summary": "Weight with optional waist, feeling and note; unlikely values confirmed; milestones and streaks; a 6-question weekly check-in; \"report a symptom\" alerts the care team at once.",
        "diagram": """sequenceDiagram
    autonumber
    actor P as Patient
    participant HT as Health Tracking
    participant MQ as Event bus
    participant ME as Messaging
    P->>HT: POST /weights (client entry ID)
    alt unlikely value
        HT-->>P: confirm (WJ·03)
    end
    HT->>MQ: weight.logged / milestone.reached
    P->>HT: PUT /checkins/{week} (save and finish later)
    P->>HT: POST /symptoms
    HT-->>P: emergency guidance at once
    HT->>MQ: symptom.reported
    MQ->>ME: urgent item for the care team""",
        "steps": [
            "Log weight (optionally waist, feeling, note); unlikely values ask the client to confirm.",
            "Milestones (first kg, 5%, 10%, goal) and streaks update; the physician sees the trend.",
            "Weekly check-in: 6 questions, can be saved and finished later.",
            "Report a symptom: urgent care-team item and emergency guidance at once.",
        ],
        "failures": ["A retried log with the same client entry ID creates no duplicate."],
        "tests": [
            "logs one entry per client entry ID",
            "asks for confirmation on an unlikely change",
            "publishes milestone.reached once per milestone",
            "saves a partial check-in and finishes it later",
            "creates one urgent care-team item per symptom report",
            "exports history as CSV with the patient's entries only",
        ],
    },
    {
        "n": 10, "slug": "reschedule-and-cancel", "title": "Reschedule and cancel", "phase": 1,
        "screens": "RS·01–06",
        "services": ["Scheduling & Booking", "Orders & Checkout", "Notifications"],
        "summary": "Move or cancel a booking; the old slot is released only when the new one is confirmed; inside 24 hours a separate policy applies.",
        "diagram": """sequenceDiagram
    autonumber
    actor C as Client
    participant SC as Scheduling
    participant MQ as Event bus
    participant NO as Notifications
    C->>SC: POST /bookings/{id}/reschedule (new slot, version, Idempotency-Key)
    SC->>SC: hold new slot, confirm, then release old slot (one saga)
    SC->>MQ: booking.rescheduled
    MQ->>NO: updated details + calendar files to client and physician
    C->>SC: POST /bookings/{id}/cancel
    alt more than 24 hours before
        SC->>MQ: booking.cancelled (free)
    else inside 24 hours
        SC-->>C: policy from Settings applies
    end""",
        "steps": [
            "Pick a new slot; hold it, confirm it, then release the old one (one saga).",
            "More than 24 hours before: free reschedule or cancel. Inside 24 hours: the policy in Settings applies.",
            "Notify the physician and care team; send updated calendar files.",
        ],
        "failures": ["If confirming the new slot fails, the original booking stays untouched."],
        "tests": [
            "keeps the original booking when the new slot cannot be confirmed",
            "releases the old slot only after the new one is confirmed",
            "applies the reschedule once for a retried request",
            "rejects a reschedule with a stale booking version (409)",
            "cancels free of charge more than 24 hours before",
            "applies the inside-24-hours policy",
            "sends updated calendar files to client and physician",
        ],
    },
    {
        "n": 11, "slug": "staff-books-for-a-patient", "title": "Staff book a call for a patient", "phase": 1,
        "screens": "AD·06",
        "services": ["Scheduling & Booking", "Orders & Checkout", "Payments", "Notifications"],
        "summary": "Staff pick a type and time; the slot is held and the patient gets a payment link; paying confirms the booking; unpaid links expire and release the slot.",
        "diagram": """sequenceDiagram
    autonumber
    actor S as Staff
    actor P as Patient
    participant SC as Scheduling
    participant OR as Orders
    participant NO as Notifications
    S->>SC: hold slot for patient
    S->>OR: POST /payment-links (holdId, Idempotency-Key)
    OR->>NO: send payment link
    NO-->>P: email / SMS
    P->>OR: pay link (flow 2, steps 3 to 5)
    Note over SC,OR: unpaid link expires and releases the slot""",
        "steps": [
            "Staff pick the type and time; Scheduling holds the slot; Orders sends the patient a payment link.",
            "Paying the link confirms the booking as in flow 2.",
        ],
        "failures": ["An unpaid link expires and releases the slot."],
        "tests": [
            "requires consultations:manage to create a payment link",
            "creates one payment link per hold",
            "confirms the booking when the link is paid",
            "refuses a second payment on the same link",
            "releases the slot when the link expires unpaid",
        ],
    },
    {
        "n": 12, "slug": "refunds", "title": "Refunds", "phase": 1,
        "screens": "AD·04",
        "services": ["Orders & Checkout", "Payments", "Scheduling & Booking", "Learning", "Notifications", "Audit"],
        "summary": "Finance or Support start a refund; policy and permission are checked; the original provider refunds with an idempotency key; access is removed and a refund receipt is sent.",
        "diagram": """sequenceDiagram
    autonumber
    actor F as Finance admin
    participant OR as Orders
    participant PA as Payments
    participant ST as Stripe / PayPal / Paystack
    participant MQ as Event bus
    F->>OR: POST /orders/{id}/refunds (Idempotency-Key)
    OR->>OR: check policy + refunds:issue
    OR->>MQ: refund.requested
    MQ->>PA: refund via original provider (key = refund request ID)
    PA->>ST: refund
    ST->>PA: webhook (signed)
    PA->>MQ: refund.succeeded
    MQ->>OR: refund receipt
    MQ->>MQ: Learning / Scheduling remove access, Audit records who""",
        "steps": [
            "Check the refund against policy and the caller's permission.",
            "Refund through the original provider with an idempotency key; wait for the webhook.",
            "Remove access or the booking, send a refund receipt, record who did it.",
        ],
        "failures": ["A duplicated refund request or webhook refunds once."],
        "tests": [
            "requires refunds:issue",
            "rejects a refund outside the policy",
            "refunds once for a retried request",
            "processes a duplicated refund webhook once",
            "removes course access or the booking after the refund",
            "records the refund in the audit log with the staff member",
        ],
    },
    {
        "n": 13, "slug": "publish-course-content", "title": "Publish course content", "phase": 2,
        "screens": "GA·09, GA·14, AD·10–11",
        "services": ["Media & Streaming", "Learning", "Identity & Access", "Audit"],
        "summary": "Upload, transcode, AI-drafted captions reviewed by a person, submit for clinical review, Super admin approval, publish; a new video version replaces the live one only on publish.",
        "diagram": """sequenceDiagram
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
    LE->>AU: every step recorded""",
        "steps": [
            "Upload; Media transcodes and drafts captions and a transcript for a person to review.",
            "Submit for approval; a physician completes the clinical review; a Super admin approves.",
            "Publish: students see it at once; a new video version replaces the live one only now.",
        ],
        "failures": ["A failed transcode leaves the live version untouched."],
        "tests": [
            "requires courses:edit to upload and courses:publish to publish",
            "keeps the live video until the new version is published",
            "refuses to publish without clinical review",
            "publishes a version once for a retried request",
            "records every step in the audit log",
        ],
    },
    {
        "n": 14, "slug": "reviews-and-feedback", "title": "Reviews and feedback", "phase": 2,
        "screens": "RV·01–05",
        "services": ["Reviews & Feedback", "Messaging"],
        "summary": "Rating and NPS after the call, optional public review (first name and initial only), low ratings open a care-team follow-up within 1 business day.",
        "diagram": """sequenceDiagram
    autonumber
    actor P as Patient
    participant RV as Reviews
    participant MQ as Event bus
    participant ME as Messaging
    P->>RV: POST /reviews (rating, NPS, share?)
    RV->>MQ: review.submitted
    alt low rating
        RV->>MQ: feedback.negative
        MQ->>ME: care-team follow-up (1 business day)
    end
    P->>RV: PATCH /reviews/{id} (hide or edit)""",
        "steps": [
            "Rate the call and give an NPS score; sharing a public review is optional.",
            "Public reviews show first name and initial only, never health details or weight.",
            "A low rating opens a care-team follow-up within 1 business day.",
        ],
        "failures": ["A second review for the same visit updates the first."],
        "tests": [
            "accepts one review per visit and updates it on a second submit",
            "publishes only with the patient's consent, as first name and initial",
            "never includes health details in a public review",
            "opens a care-team follow-up for a low rating",
            "hides a review when the patient asks",
        ],
    },
    {
        "n": 15, "slug": "video-streaming", "title": "Video streaming on Vimeo", "phase": 1,
        "screens": "VOD·01–06",
        "services": ["Video Streaming", "Orders & Checkout", "Payments"],
        "summary": "Staff upload free, ad/preview and premium videos to Vimeo; viewers watch free videos and preview their favorite ad before paying to permanently unlock streaming and downloads.",
        "diagram": """sequenceDiagram
    autonumber
    actor E as Staff editor
    actor U as Viewer
    participant VI as Video Streaming
    participant VM as Vimeo
    participant PA as Payment webhook
    E->>VI: POST /v1/video/videos/uploads (Idempotency-Key)
    VI->>VM: POST /me/videos (approach = tus)
    VI-->>E: 201 uploadLink
    VM->>VI: POST /webhooks/vimeo (signed, ready)
    U->>VI: GET /v1/video/videos/{freeId}/stream
    VI-->>U: 200 Vimeo embed, HLS and downloads
    U->>VI: GET /v1/video/videos/{premId}/preview?adVideoId={adId}
    VI-->>U: 200 ad preview + purchase price
    U->>VI: POST /v1/video/videos/{premId}/checkout (Idempotency-Key)
    PA->>VI: POST /webhooks/video-payments (signed, paid)
    U->>VI: GET /v1/video/me/library & /stream & /download
    VI-->>U: 200 permanent access, stream and downloads""",
        "steps": [
            "Staff create a Vimeo TUS upload ticket for free, ad/preview, or premium videos; Vimeo webhooks or sync mark the video ready.",
            "Any viewer can list videos and immediately stream or download free videos.",
            "For premium videos, viewers can browse and preview their favorite ad clip before checkout.",
            "After payment settles (via signed webhook, confirmation, or order.paid event), an entitlement grants permanent access in the user's library for streaming and downloading anytime.",
        ],
        "failures": [
            "Unpaid viewers attempting to stream or download a premium video receive 403 payment_required.",
            "Invalid Vimeo or payment webhook signatures are rejected with 401.",
        ],
        "tests": [
            "requires courses:edit permission to upload videos to Vimeo",
            "creates a Vimeo TUS upload ticket once per Idempotency-Key",
            "marks uploaded videos ready via signed Vimeo webhook and rejects bad signatures",
            "allows public streaming of free videos",
            "allows viewers to preview a chosen favorite ad before paying for a premium video",
            "blocks unpaid streaming and downloading of premium videos with 403",
            "unlocks permanent library, streaming and download access after signed payment confirmation",
            "revokes access when a purchase is refunded",
        ],
    },
]

PHASE = {0: "Phase 0 · Foundations", 1: "Phase 1 · Consulting", 2: "Phase 2 · Coaching program", 3: "Phase 3 · Streaming and scale"}


def doc(f):
    nn = f"{f['n']:02d}"
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(f["steps"], 1))
    fails = "\n".join(f"- {s}" for s in f["failures"])
    tests = "\n".join(f"- [ ] {t}" for t in f["tests"])
    return f"""<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->
# Flow {f['n']}: {f['title']}

{PHASE[f['phase']]} · Screens {f['screens']} · Services: {', '.join(f['services'])}

{f['summary']}

```mermaid
{f['diagram']}
```

## Steps

{steps}

## Failure paths

{fails}

## Automated tests

[`tests/e2e/src/flows/{nn}-{f['slug']}.e2e-spec.ts`](../../tests/e2e/src/flows/{nn}-{f['slug']}.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

{tests}
"""


def spec(f):
    tests = "\n".join(f"  it.todo({json.dumps(t)});" for t in f["tests"])
    return f"""// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow {f['n']}: {f['title']} — see docs/flows/{f['n']:02d}-{f['slug']}.md

describe({json.dumps(f"Flow {f['n']}: {f['title']} ({PHASE[f['phase']]})")}, () => {{
{tests}
}});
"""


def index():
    rows = "\n".join(
        f"| {f['n']} | [{f['title']}]({f['n']:02d}-{f['slug']}.md) | {f['phase']} | {f['screens']} | {len(f['tests'])} |"
        for f in FLOWS
    )
    total = sum(len(f["tests"]) for f in FLOWS)
    return f"""<!-- Generated from tools/generators/flows/flows.py -->
# Flows

Every designed user journey, with a sequence diagram, steps, failure paths and its automated test suite. {total} test scenarios in total.

| # | Flow | Phase | Screens | Test scenarios |
| --- | --- | --- | --- | --- |
{rows}
"""


if __name__ == "__main__":
    for f in FLOWS:
        nn = f"{f['n']:02d}"
        (ROOT / "docs/flows").mkdir(parents=True, exist_ok=True)
        (ROOT / "tests/e2e/src/flows").mkdir(parents=True, exist_ok=True)
        (ROOT / f"docs/flows/{nn}-{f['slug']}.md").write_text(doc(f))
        existing = ROOT / f"tests/e2e/src/flows/{nn}-{f['slug']}.e2e-spec.ts"
        if not existing.exists() or "it.todo" in existing.read_text() and "it(" not in existing.read_text():
            existing.write_text(spec(f))
    (ROOT / "docs/flows/README.md").write_text(index())
    print(f"{len(FLOWS)} flows, {sum(len(f['tests']) for f in FLOWS)} scenarios")
