# Future external Excel availability editor

The existing Care dataset and PostgreSQL reservation tables remain authoritative. Excel must be an editing interface over that state, not a second booking database. No workbook or external connection is created by this change.

## Existing boundary

- `GET /v1/staff/hospital` returns the current canonical roster, allocation CSV and application reservation state for an authenticated supervisor.
- `POST /v1/staff/schedule/validate` accepts `{csv}` and returns validation counts and an opaque snapshot token.
- `POST /v1/staff/schedule/sync` accepts `{csv,validationToken}` and rechecks the snapshot under database locks before committing.

The current editor permits `booking_status` (`available`, `booked`, `blocked`) and `patient_id` edits for existing canonical rows. A booked allocation requires a known patient ID; other statuses require it blank. Slot/doctor IDs, dates and identity/time columns are immutable in this workflow. To add new dates, change slot durations or add a doctor, extend the canonical roster import with explicit validation first.

Sync rejects stale snapshots, unknown patients, duplicate/missing rows, changed identity columns, overlapping patient allocations and changes to app-reserved slots. Slot locks coordinate sheet allocations with consultation and diagnostic bookings. A successful sync updates the same `swagat_slots` records used by patient availability and preserves an event in `swagat_events`. App appointment cancellation must use its confirmed cancellation workflow; a sheet cannot delete a patient booking.

## Later connector design

1. Choose the external workbook and hosting/connector identity explicitly.
2. Add a scoped integration credential that can read the exported roster and validate/sync allocations only. Do not put Neon credentials, supervisor cookies or setup codes in spreadsheet cells or browser scripts.
3. Fetch the latest roster before edits. Preserve slot IDs and all immutable columns.
4. Submit edits for validation, show the proposed changes, then sync using the returned snapshot token. If any booking changed meanwhile, reload and resolve the conflict instead of overwriting.
5. Record connector identity, batch/request ID, timestamp and outcome in the audit event. Poll or publish successful changes back to Excel so application bookings are visible.

The current account gateway uses browser sessions and CSRF for supervisor actions. It does not yet issue integration credentials. A future connector must receive that narrow capability explicitly; it must not bypass role checks or write arbitrary SQL to Neon.
