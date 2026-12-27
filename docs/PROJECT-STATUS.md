# SWAGAT 1.0 — Project Status

## Built on `main`

| Workstream | Implemented | Remaining |
|---|---|---|
| Patient portal | Installable PWA shell, verification, booking and rescheduling flows | Production identity verification, hospital availability, UX/accessibility review |
| Scheduling/API | PostgreSQL migrations, transactional booking/rescheduling/cancellation, diagnostics, report delay, OpenAPI and tests | Synthetic HIS adapter with 4 departments, 20 doctors, 2 nurses, 10 patients and schedule enforcement; later live HIS/EHR adapter, deployed database and operations |
| Phone agent | Twilio fixture; Exotel/Pipecat demo; interruption handling; five-call/minute limit; escalation, nurse handoff and no-answer state | Guarded open conversation, real verification/booking, transcripts, production telephony and monitoring |
| Staff operations | Supervisor/triage demo queues, assignment and acceptance | Production authentication, backend RBAC and audit enforcement |
| WhatsApp | Meta sender, templates, opt-in, idempotent worker, signed webhook and deduplication | Template approval, HTTPS webhook, secrets and opted-in recipient test |

## Ownership and next work

- **Parasmani:** portal and WhatsApp implementation is complete. Finish Meta approval, environment configuration, webhook setup, recipient testing, and final copy/timing.
- **Ayush:** persistence, scheduling, hospital workflow endpoints, migrations, OpenAPI, and concurrency tests are complete. Build the real hospital adapter and production database deployment.
- **Vernit:** phone demo, interruption/rate limiting, escalation, handoff, no-answer handling, tests, and demo docs are complete. Build guarded conversational orchestration, real verification/booking, transcripts, and production telephony.

## Recommended order

1. Freeze contracts, events, error codes, identity fields, and role permissions.
2. Deploy staging API/PostgreSQL and connect one hospital adapter.
3. Complete the vertical slice: call -> verification -> booking/rescheduling -> escalation -> WhatsApp.
4. Add production authentication, RBAC, audit, consent, retention, monitoring, and alerting.
5. Complete Meta testing and run a controlled end-to-end pilot.

## Synthetic hospital source

The demo uses fictional records and deterministic availability. The synthetic adapter supports the existing hospital contract, transactional reservations, patient history, and department-aware triage.

## Limitations

This is a vertical-slice/demo baseline. Fixtures, mock staff pages, recognized help phrases, and mock providers remain. The agent must not diagnose, provide medical advice, invent availability, or directly mutate records outside approved backend tools.
