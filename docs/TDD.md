# SWAGAT 1.0 — Technical Design

`packages/contracts/index.mjs` is the shared runtime contract source and `docs/openapi.json` is the HTTP contract. Contract, event, role, and error-code changes require tests.

## Components

- `apps/phone-agent`: Twilio/Exotel ingress, Pipecat demo, interruption, rate limiting, and escalation.
- `apps/api`: services, mock providers, role checks, and workflows.
- `apps/api/persistence`: PostgreSQL migrations and transactional repositories.
- `apps/web`: patient PWA, staff demo surfaces, WhatsApp sender/worker, and Meta webhook.
- `packages/contracts` and `tests`: shared schemas and integration coverage.

Core identifiers are `patientId`, `appointmentId`, `requestId`, `caseId`, `eventId`, and `actorId`. Appointment changes emit one event per committed change; notification consumers deduplicate by event identity and claim work before sending.

## Security and reliability

Backend authorization separates view, create, edit, approve, export, and delete. Secrets are environment values. Webhooks verify the raw signed body and challenge token. Audit failed access, exports, unusual bulk access, and sensitive actions. Use idempotency keys, transactions for competing slots, bounded retries, and explicit handoff/no-answer states.

## Phone flow and release gates

Ingress -> validation -> rate limit -> consent/identity -> guarded intent -> allow-listed workflow tool -> confirmation or escalation -> event notification. Barge-in cancels speech while preserving request state. Every PR runs `npm test`, contract consistency, and relevant fixtures. Staging additionally requires authorization, migration, webhook, duplicate-event, and phone-to-notification tests.
