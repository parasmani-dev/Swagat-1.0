# Swagat Care Hospital on Swagat 1.0

Repository: `parasmani-dev/Swagat-1.0`. This implementation uses this repository's Node HTTP API, PostgreSQL ledger, patient verification, diagnostic orders, notification events and static web app. It does not import the Negotiator/Round 2 app, its database, credentials, patients or runtime settings.

## New data

The default `care` profile reads `fixtures/doctor-availability.csv` and `fixtures/hospital-directory.csv`. It contains 16 doctors in seven clinical departments, 3,162 half-hour doctor slots and 26 directory locations. The shift window is 28 December 2026–12 January 2027. Night slots retain their actual next-day dates, including 36 spillover slots on 13 January. General Medicine and overnight Emergency cover the specified Sundays. Breaks remain excluded.

The directory copy repairs LOC-001 by inserting its missing, unknown shift-hours field; capacity and later columns retain their original meaning. Original files in Downloads are untouched. Department, doctor, resource, session, working-hours and service records are generated from this roster rather than a second hand-edited doctor list.

Fresh fictional patients:

| ID | Name | Existing scan order |
|---|---|---|
| 200001 | Neel Shah | CARE-SCAN-ORDER-1 |
| 200002 | Ira Patel | CARE-SCAN-ORDER-2 |
| 200003 | Aarav Sen | None |
| 200004 | Tara Kapoor | None |
| 200005 | Rehan Bose | None |
| 200006 | Mira Dutta | None |

All start without appointments and with WhatsApp opt-in false. New registrations receive numeric IDs above this cohort. Registration does not create a clinician order. Contact numbers use fictional NANPA 555 numbers. No new real hospital integration is claimed.

## Start this repository

Use Node 24.22.3 or later and this repo's existing PostgreSQL setup. No new package dependency is required.

```powershell
cd path\to\Swagat-1.0
npm ci
# Create .env from .env.example. Set DATABASE_URL to your local/staging Postgres.
# Keep SWAGAT_HOSPITAL_DATASET=care and SWAGAT_DATABASE_SCHEMA=swagat_care.
npm run dev
# In a second terminal, from the same directory:
npm run dev:web
```

Patient portal: http://127.0.0.1:4173/ . Operations dashboard: http://127.0.0.1:4173/hospital . API: http://127.0.0.1:4100/v1 . These are separate from the older app on port 3000.

The Care profile defaults to a separate PostgreSQL schema `swagat_care`; it preserves pre-existing `public` data. Use a fresh database/schema when changing fixture profiles. Startup applies the additive `010-schedule-allocations.sql` migration. Without DATABASE_URL, consultation/registration run in memory; CSV sync and linked diagnostics explicitly require PostgreSQL and do not pretend to persist.

The local operations token is `mock-supervisor`. This is a **fictional local/staging credential**, not production authentication. Patient verification uses the existing fictional code `123456`. Do not expose these demo authentication paths as a real hospital service. Existing local supervisor/triage pages still require `SWAGAT_ENABLE_MOCK_STAFF=1`; the new dashboard requires an explicit supervisor bearer token on every private API request. No old hospital_admin password applies here.

## Calls and triage dashboard

The hospital dashboard includes **Calls & handoffs** and **Triage team**, using the existing authorized escalation API. It refreshes every five seconds while visible. The two accounts are **Nisha Pillai** (`NUR001`) and **Kiran Sood** (`CARE-NURSE-02`). Supervisors can assign requests to either enabled account; each nurse's workspace shows only their assigned requests and supports acceptance/resolution. Shift hours and on-duty availability are not supplied, so the dashboard does not infer them from account status. Tokens and hashes are never included in the nurse roster response.

For this local fictional workspace only, Nisha's access token is `mock-triage` and Kiran's is `mock-triage-backup`. Enter the relevant token at `/triage`; the existing API enforces ownership independently of the UI. Configured deployment authentication remains a separate requirement.

The browser and Exotel agents currently run on teammates' machines. Their full call lifecycle/conversations are not connected to this local dashboard. Existing handoff requests will appear once both agents use the same backend. The dashboard displays recorded call references, priorities, case status, assignments and acceptance. It never claims an accepted case proves a connected telephone call, never generates example conversations, and does not expose recordings. This update adds no agent runtime, ingestion endpoint, provider setting or database migration.

## Sheet workflow

1. In Operations, connect with the local supervisor token, then open Doctor availability.
2. Download the complete allocation CSV. Import it into Google Sheets with text/date/formula auto-conversion disabled.
3. Edit only `booking_status` and `patient_id`. Status is `available`, `booked` or `blocked`. Booked requires a known numeric patient ID; other statuses require a blank ID. Slot IDs, dates, doctor details and ISO timestamps cannot be changed through allocation sync.
4. Export the complete Google Sheet as CSV. Upload, Validate, inspect the counts, then Sync validated changes.
5. Refresh the patient/voice API availability. For example, allocate `DOC-011-2026-12-28-0900` to `200002`: that scan slot disappears from available diagnostic options for Neel. Allocate `DOC-001-2026-12-28-0900` to `200003`: Dr. Ananya Sharma's 09:00 consultation is unavailable and 09:30 remains available if unreserved.

Allocation state persists on the existing canonical `swagat_slots` row. Staff-entered external bookings block availability but are not app-created appointments, consent records or notification sends. The CSV includes external allocations; the dashboard separately shows app reservation status. Use the app's existing cancellation/replacement flow for app appointments.

#### Pull from a private Google Sheet on Render

Enable the Google Sheets API in your Google Cloud project. Create a service account and share only the allocation spreadsheet with its email as **Viewer**. Set these environment variables on the account-backed Swagat web service in Render:

- `SWAGAT_GOOGLE_SHEET_ID` = `1UMzLJjxqQf4Juk3nur6CjwO1seYC6TKO5B39e4jGvRM`
- `SWAGAT_GOOGLE_SHEET_GID` = `1496706560`
- `SWAGAT_GOOGLE_SERVICE_ACCOUNT_JSON` = the complete service-account key JSON, stored as a server-side secret.

In Reception, open **Doctor availability → Pull from Google Sheets → Validate → Sync**. Pull and Validate leave bookings and allocations unchanged. Review the change count before Sync. The sheet is a full roster snapshot, so existing sheet allocations omitted from it can be released. Keep existing allocations in the sheet unless you intend to release them. A pull pads times displayed as `9:00` to `09:00` and treats `unavailable` with no patient ID as `blocked`. Other roster fields must match the canonical roster. Remove all three environment variables and redeploy to hide the pull button. CSV upload stays available.

For no-click sync, also set `SWAGAT_GOOGLE_SHEET_AUTO_SYNC=true` and optionally `SWAGAT_GOOGLE_SHEET_POLL_SECONDS=30` (15–3600). After deploying, wait for the Reception status to show auto-sync is active. The first successful read establishes a baseline and writes no allocations. Subsequent polls compare each row’s status and patient ID to the saved baseline. Only changed rows can update PostgreSQL, and a stale poll cannot undo a newer poll. Set the flag to `false` and redeploy to stop automatic writes.

For example, change an available row to `unavailable` and leave `patient_id` blank. After the next successful poll, Reception shows it as blocked, an open consultation slot picker refreshes, and new agent lookups exclude it. If any edited row conflicts with an app reservation or another validation rule, the entire pending batch is held and Reception shows the failure code. Correct the sheet and the worker will retry on the next poll. An option already read aloud can become stale, so the booking API rechecks it at confirmation.

Validation rejects incomplete/duplicate files, changed roster fields, unknown patients and overlapping patient allocations. Sync rechecks a snapshot token and locks canonical slots in the same order as booking. Consultation booking, consultation rescheduling, diagnostic booking and review rescheduling all check the allocation state under a slot lock. Existing PostgreSQL reservation uniqueness, ownership, confirmation, report approval and idempotency mechanisms remain in place. A race has one successful writer; stale requests must refresh and validate again.

## Rehearsal

1. In the patient portal, verify `200001` using `123456`.
2. Choose General Medicine and Dr. Ananya Sharma, visit date 2026-12-28. Load existing orders. Choose a 10:00 scan and 14:00 review. Estimated report is 12:30; earliest review is 13:00. Earlier review options show a timing rejection. Confirm both appointments explicitly.
3. Reload the order: it shows the existing scan/review and does not offer duplicate booking. The backend also rejects a second booking for that order.
4. Report-delay updates and patient-approved review changes use the existing diagnostic API. The regression test delays the report to 15:00 and moves the review to Dr. Arjun Mehta at 16:00, retaining the original scan ID and slot. There is no fabricated automatic replan. The current portal shows report/order status; the full report-change controls remain in the existing integration/API workflow.
5. Use the dashboard to show blocked/busy slots, fresh patients, directory floors/accessibility and the persisted event timeline. Agent tool callers use these same versioned backend availability endpoints.

One radiologist is scheduled at each scan time; the supplied fixed roster therefore permits one scan at a time. Arbitrary overlapping/new radiologist schedules are outside allocation sync and need a separately reviewed roster import/capacity change. New date windows also require updating the canonical CSV and regenerating the profile, not changing identity/time fields in an allocation sheet.

## Validation and integration boundary

`npm test` explicitly pins unchanged legacy regression fixtures using `tests/support/legacy-fixture.mjs`. This is test isolation, not a runtime fallback. The Care tests start independent child API processes with `care` selected and check the actual new roster, midnight rollover, Sunday exceptions, numeric registration, proxy authorization, PostgreSQL sync/book races, report-delay review movement and persistence after API restart. Run with `TEST_DATABASE_URL` to include PostgreSQL tests. CI already provisions PostgreSQL 16. The OpenAPI regression still requires every versioned operation to succeed and validates its response and authorization failures.

The teammate's uncommitted Render/notification work on `feat/portal-whatsapp` is intentionally untouched. This PR targets main and does not deploy, change Meta's callback, send handset messages or claim Exotel/browser-agent end-to-end acceptance. Integrate and rehearse the teammate's voice/WhatsApp branches before deployment. The earlier no-paid-hosting constraint still applies.

Rollback a sheet allocation by downloading the current CSV, reverting the allocation and validating/syncing again. To roll back this PR, stop the API, revert the commit, and select the original database/schema/profile. Do not drop schemas, appointments or the new allocation columns as part of code rollback; retain the audit data and take a PostgreSQL backup before any manual data restoration. The old checked-in fixtures remain test-only evidence.
# Browser voice verification

For local synthetic browser tests without PostgreSQL, the API can use an in-memory PIN adapter. Set distinct, non-placeholder `SWAGAT_SERVICE_TOKEN` and `SWAGAT_PIN_RECEPTION_TOKEN` values in the ignored `.env` file, leave `DATABASE_URL` blank, and start the loopback API with `npm run dev`. This mode is only for local synthetic tests: PIN verifiers, lockouts, calls, and sessions are process-local and are cleared when the API restarts. It is not suitable for a hospital pilot.

Enroll or reset a PIN after reception has verified the synthetic patient's identity by running `./tools/enroll-demo-voice-pin.ps1` from the repository root. The script accepts only patient IDs `200001`–`200006`, prompts for a patient-chosen six-digit PIN without echoing it, and sends it to the local API using the separate reception token. Start the browser voice server with the same `.env` so it uses the matching service credential.

For durable testing, start the PostgreSQL-backed Care API and configure both voice entry points with the same server-side `SWAGAT_API_URL` and `SWAGAT_SERVICE_TOKEN`. Reception enrollment remains separate. The fixture's default mock service token cannot create or verify voice calls.

Reception inspects a photo ID in person and submits the patient ID, the date of birth from the document and the `IN_PERSON_PHOTO_ID` attestation to `POST /v1/staff/voice-pin/verify-identity`. The API compares the date of birth with the patient record. A match returns a single-use `verificationId` valid for five minutes for that patient. Submit it with the patient ID and the privately chosen six-digit PIN to `POST /v1/staff/voice-pin`. Each reset requires another check. Ten failed checks within ten minutes pause checks for the reception credential.

Both requests require the dedicated `SWAGAT_PIN_RECEPTION_TOKEN`. Use a trusted API client without request-body logging or shell history. Migration 014 records verification outcomes and completed enrollment or reset actions in `swagat_pin_enrollment_audit`. The audit includes the patient reference when found, verification method, timestamps and reception account. It excludes PINs, dates of birth, document details and bearer credentials. The demo uses a shared reception credential, so its audit identifies the reception account. Individual operator attribution requires individual reception credentials. Mock mode keeps audit records in memory. The synthetic tool accepts patient IDs 200001–200006.

The browser pauses its microphone during masked input. Voice call tokens expire after 900 seconds by default and require the API-issued call context. Failed PIN attempts are counted per enrolled patient, with a default limit of five and a ten-minute cooldown. With SWAGAT_PATIENT_PIN=1 the portal uses the same verifier and cooldown as voice. Migration 011 owns swagat_voice_pins and swagat_voice_calls. Migration 015-patient-pin.sql adds only single-use, ten-minute registration grants. The audited reception reset replaces the verifier, clears the cooldown and revokes all patient sessions and authenticated calls. The portal uses a separate one-hour session. Call tokens require X-Swagat-Voice-Call and expire at call end or timeout. The old 008 demo table is unused. Re-enroll any patients from that prototype through reception.

The browser can offer linked scan and review times for one unbooked diagnostic order. The portal handles multiple orders and review replacement. Exotel submits and polls dashboard cases using server-side service credentials. Live phone PIN entry requires separate DTMF privacy validation.
