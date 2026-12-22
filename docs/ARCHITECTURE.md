# SWAGAT 1.0 — Architecture

```mermaid
flowchart LR
 P[Patient phone] --> TEL[Twilio / Exotel]
 TEL --> VA[Phone agent + guardrails]
 PWA[Patient PWA] --> API[API services]
 VA --> API
 API --> DB[(PostgreSQL)]
 API --> HIS[Hospital adapters]
 API --> EVT[Appointment/request events]
 EVT --> W[Notification worker]
 W --> WA[WhatsApp Cloud API] --> P
 API --> STAFF[Supervisor / triage / receptionist]
```

Voice and web clients never write hospital records directly. They call the API contract. The API owns authorization, validation, workflow state, and event emission. Hospital integrations are adapters behind that contract. WhatsApp is outbound/event-driven; inbound webhooks are authenticated, deduplicated, and acknowledged.

Local uses fixtures and mock providers. Staging should use managed PostgreSQL, a test telephony number, Meta test recipients, HTTPS webhooks, and synthetic data. Production requires managed secrets, observability, backup/restore, staff authentication, and approved hospital integrations.

Reception handles registration/basic appointment requests; triage handles assigned work; supervisors see chats, escalations, and reports and assign cases; admins manage configuration and access. Sensitive permissions are enforced by backend policy and audited.

## Synthetic HIS source

The local demo reads the synthetic hospital directory and working schedules from the fixture, with PostgreSQL maintaining the reservation ledger, patient histories and nurse coverage. The source is replaceable by a future HIS/FHIR connector.
