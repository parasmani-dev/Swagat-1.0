# External hospital adapter boundary

## Current implementation and scope

The canonical hospital interface is `packages/contracts/hospital-adapter.ts`. The current runtime adapter is `createSyntheticHospitalAdapter` in `apps/api/hospital/synthetic-adapter.mjs`. It is created during `createPostgresApi` startup, and reads the locally persisted synthetic patients, orders, availability and reports. The demonstration directory and slot times are supplied by `fixtures/hospital.json` and `apps/api/hospital/synthetic-fixtures.mjs`; they are not fetched from a real hospital. No real hospital connection, appointment reservation or report delivery is configured.

The synthetic hospital and Swagat share one PostgreSQL reservation ledger. Its adapter accepts an internal optional transaction handle so Swagat can reserve slots, persist the result and write notification events atomically within the same database. This is a synthetic implementation feature. The public `HospitalAdapter` interface remains independent of PostgreSQL transactions.

## Contract mapping

| Operation | Synthetic behavior | External adapter responsibility |
|---|---|---|
| `getPatient(externalId)` | Reads a local synthetic patient and maps identifiers | Resolve the hospital's stable patient identifier and map approved administrative fields |
| `getOrder(externalId)` | Reads a seeded diagnostic order | Fetch authorized diagnostic orders and dependencies, including the required review service |
| `listAvailability(resourceExternalId, date)` | Uses configured capacity-one slots and local active reservations | Retrieve current hospital resource capacity, slot status and time-zone-aware start/end timestamps |
| `createBooking(request)` | Atomically reserves one or more local slots and records an idempotent outcome | Apply the hospital's reservation semantics and return confirmed, partial, unknown or rejected outcomes with stable booking references |
| `reconcileBooking(idempotencyKey)` | Retrieves a previous persisted synthetic outcome | Look up the remote operation after a timeout or unknown response before attempting another write |
| `getReportStatus(orderExternalId)` | Reads synthetic administrative report status | Fetch readiness estimates, actual ready time and delay metadata from an authorized report-status interface |
| `cancelBooking(bookingRef, reason)` | Changes local appointment status and releases capacity; linked cancellation is coordinated by Swagat | Submit an explicitly approved cancellation to the hospital and reconcile the result before releasing a local reservation |

`supportsLinkedBooking` describes the hospital capability. The synthetic adapter sets it to true because the local transaction can reserve scan and review together. A real adapter must report the capability supported by its source system. Diagnostic clinical findings are outside this contract. Patient and staff authentication belongs to Swagat; phone-number lookup alone never authorizes private hospital data.

## Focus of the future hospital integration

The present scheduling and diagnostic services also use local SQL for slot availability, review/consultation rescheduling, report updates and linked dependency management. Production integration therefore requires connecting those operations to the external hospital, not simply replacing the adapter constructor. The following behavior must be implemented and tested with a supplied hospital sandbox before live use.

- **Source IDs and identity:** map local patient, service, order, resource, slot and appointment references to stable hospital identifiers and enforce verified ownership.
- **Remote ordering and reservations:** obtain authoritative availability and reservation results from the hospital. PostgreSQL's unique constraint protects local capacity-one records; it cannot prevent conflicts with bookings made outside Swagat at the real hospital.
- **Transaction separation:** a remote booking/cancellation cannot participate in Swagat's PostgreSQL transaction. Persist a remote-operation record and idempotency key before making the external call. Reconcile unknown results and partial bookings before retrying. Apply compensating or manual resolution according to the hospital's policy. Do not release a local reservation or emit a confirmed/cancelled event until the authoritative outcome is established.
- **Rescheduling:** obtain an external reschedule/reconciliation contract or a defined reserve-and-cancel workflow. Preserve the previous reservation until the replacement outcome is known. Enforce the hospital's start-time and staff-exception rules.
- **Report ingestion:** authenticate hospital status updates, handle replays and out-of-order updates according to their source version/timestamps, use authoritative estimated and actual times, and preserve the consent-dependent review workflow. The current report endpoint is a synthetic service-facing update route.
- **Delivery:** publish appointment and report-delay events from the committed canonical state. Use verified provider callbacks/reconciliation for ambiguous external delivery outcomes and approved templates/credentials for live messages.

## Synthetic-only behavior

Patient-ID-only demo sign-in, mock service/staff tokens, fixture hospital patients and dates, capacity-one fixture slots, synthetic report changes, local adapter reservations, and mock WhatsApp/SMS delivery are demo behavior. The actual Twilio verification/voice integration, hospital credentials and field mapping, live notification provider configuration and live external failure/recovery tests remain integration work. The existing adapter interface and `APOLLO_TO_SWAGAT_FIELD_MAP` outline provide the integration boundary, not evidence of an Apollo or live HIS connection.

## Synthetic HIS directory

The demo source contains fictional departments, clinicians, patient histories, triage coverage, services and working schedules. Consultation and diagnostic booking enforce session eligibility, approved leave and capacity-one reservations. The synthetic adapter exposes directory and history operations alongside the existing HospitalAdapter contract. Department-aware triage assignment checks stored nurse coverage.
