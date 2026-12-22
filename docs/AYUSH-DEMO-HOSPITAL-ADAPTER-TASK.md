# Ayush task — Demo hospital adapter and seeded availability

## Objective

Build the local hospital-system adapter for the Swagat 1.0 demo. It must behave like a small hospital scheduling system without depending on a real HIS/EHR. Keep the existing `HospitalAdapter` contract stable so a real connector can replace this implementation later.

## Demo scope

Seed only the resources required for the demonstration:

- Departments: General Medicine, Pediatrics, and Diagnostics.
- Doctors: two consultation doctors and one diagnostics doctor.
- Nurses: two triage nurses with department assignment and active/inactive status.
- Patients: synthetic patients with numeric IDs only.
- Availability: deterministic 30-minute slots for the next demo dates; no past slots.
- Capacity: one patient per slot; blocked slots must never be offered.

Use synthetic identifiers such as `dept-general`, `doctor-general-1`, and `nurse-triage-1`. Do not use real patient or staff data.

## Required behavior

1. `GET /directory/doctors` returns only active seeded doctors and supports department filtering.
2. `GET /slots?doctorId=...` returns future available slots, excluding booked, held, blocked, and expired slots.
3. Booking is transactional and idempotent. Two patients competing for one slot produce exactly one confirmation.
4. Rescheduling preserves the original appointment until the replacement slot is successfully reserved.
5. Cancellation releases the slot and preserves appointment history.
6. A sensitive escalation can be assigned only to an active nurse in the matching department; a supervisor assignment is required before nurse acceptance.
7. The adapter must never expose clinical findings. It returns administrative scheduling and directory data only.

## Suggested implementation

- Extend the synthetic fixture/seed data and add a migration only if the existing schema cannot represent the resource.
- Keep the local PostgreSQL reservation ledger as the source of truth for the demo.
- Keep `createSyntheticHospitalAdapter` behind the existing `HospitalAdapter` interface.
- Add an explicit configuration such as `HOSPITAL_ADAPTER=synthetic` rather than hard-coding a future real provider.
- Add contract tests for department filtering, nurse assignment, slot exclusion, idempotency, concurrency, rescheduling, and cancellation.

## Acceptance criteria

- A new or existing demo patient can discover a department/doctor, see valid availability, book, reschedule, and cancel.
- A concurrent booking test has one winner and no duplicate appointment.
- A supervisor can assign a matching triage nurse, and an unassigned/inactive nurse is rejected.
- `npm test` passes with no real hospital credentials.
- README/status docs state clearly that this is synthetic demo data.

## Not in this task

Do not add a real hospital API, real patient data, clinical decision logic, unrestricted staff access, or production onboarding. A later connector will map a supplied HIS/FHIR contract into the same adapter interface.
