# PostgreSQL integration and focused review evidence

## Reproduction and environment

Branch: `ayush`. Baseline reviewed: `f2f3866` (persistent PostgreSQL scheduling, diagnostics, cancellation and notification routing), followed by evidence commit `70b529e` and integration of `origin/main` at `a70ece0` (approved WhatsApp templates and Meta webhook handler). The recorded results below are from the merged worktree.

Verification date: 2026-12-20. Test database: PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) in a local Docker container on loopback. A clean `npm ci` completed with zero reported vulnerabilities. The machine's installed Node was v24.19.0 (npm 11.17.0), below the repository's declared Node v24.22.3. The full suite was therefore also rerun on the declared version using an isolated npm execution package; the installed Node was not replaced.

```powershell
npm ci
$env:TEST_DATABASE_URL = 'postgresql://USER:PASSWORD@127.0.0.1:55432/TEST_DATABASE'
npm test
npm exec --yes --package=node@24.22.3 -- node --test tests/*.test.mjs
```

Use a disposable PostgreSQL instance with a test role that can create and drop its own databases and schemas. The migration tests create two randomly named databases within that instance, apply the real migration SQL, and drop only those test databases in teardown. The other PostgreSQL tests use random isolated schemas. They do not reset or change the shared manual demo appointments. A database-catalog check confirmed no generated `swagat_test_` databases remained after cleanup. The existing GitHub Actions workflow provisions PostgreSQL 16 and sets `TEST_DATABASE_URL` before `npm test`.

### Recorded results

| Command | Node | Pass | Fail | Skipped |
|---|---|---:|---:|---:|
| `npm test` with `TEST_DATABASE_URL` | 24.19.0 | 36 | 0 | 0 |
| `npm exec --yes --package=node@24.22.3 -- node --test tests/*.test.mjs` with `TEST_DATABASE_URL` | 24.22.3 | 36 | 0 | 0 |

Complete captured output is available in [npm test results](postgres-integration-test-results.txt) and [declared Node version results](postgres-integration-node-24.22.3-results.txt). Both commands exited successfully. The merged suite includes the incoming Meta webhook verification and deduplication test, plus strict recipient handling. These runs include the mock tests and the real PostgreSQL integration tests; the PostgreSQL path was not skipped.

## Concurrent operation evidence

| Scenario | Verified outcome | Test file |
|---|---|---|
| Two independently authenticated patients attempt one free consultation slot from separate API instances | `201` and `409`, in either order; exactly one reservation; concurrent retries return one committed appointment ID and event | `tests/postgres-scheduling.test.mjs` |
| Two patients with existing diagnostic bookings simultaneously move their reviews to the same free slot | `200` and `409`, in either order; losing review and both scan appointments stay unchanged; one reschedule event; winner replay matches its original response | `tests/postgres-concurrency.test.mjs` |
| Concurrent cancellation requests using the same or different keys | Both return `CANCELLED` for the same appointment; exactly one cancellation event and released reservation | `tests/postgres-cancellation.test.mjs` |
| Cancellation races rescheduling or another patient's booking | Final cancelled record stays cancelled; a competing request either succeeds in the serialized order or receives `409`; only one active booking owns the released slot | `tests/postgres-cancellation.test.mjs` |
| Review cancellation races a report-delay approval | The diagnostic order lock serializes the two changes; the scan stays unchanged, the review stays cancelled, and only one cancellation event is written | `tests/postgres-cancellation.test.mjs` |
| Connection loss after cancellation commits, followed by a fresh verified session | Same idempotency key returns original cancellation, with no duplicate event or reservation | `tests/postgres-cancellation.test.mjs` |
| Two report-delay workers claim the same notification | One simulated SMS dispatch, one durable sent receipt, no replay dispatch; consent and stale approval rules rechecked | `tests/postgres-scheduling.test.mjs` |
| Two appointment workers claim a cancellation, then a new worker replays the feed | Exactly one simulated cancellation message; older confirmation/reschedule events skipped as stale; restart yields `ALREADY_HANDLED`; opt-out, provider-failure and active-lease behavior verified | `tests/postgres-cancellation.test.mjs` |

Notification claims and receipts are durable across API processes and worker restarts. A nonexpired delivery lease excludes another worker. An ambiguous external provider send still depends on provider reconciliation/idempotency; these tests use synthetic senders and do not claim external delivery guarantees.

## Migration verification

`tests/postgres-migrations.test.mjs` exercises actual empty and populated databases, not just an in-memory mock or a generated SQL snapshot.

| Case | Verification | Result |
|---|---|---|
| Fresh PostgreSQL database | Asserted zero tables before startup; applied `001` through `006`; checked active-slot and pending-approval unique indexes; booked a slot; restarted another API; verified appointment, event and occupied slot | PASS |
| Existing pre-delay / pre-cancellation database | Applied only `001–003`; inserted four legacy appointments (confirmed, pending, scan, review), a delayed diagnostic report, existing registered patient, booked-request result and delivered receipt; applied `004–006` through normal API startup | PASS |
| Legacy data and upgrade repeatability | Compared all four appointment rows before and after migration; checked existing receipt and booking replay, numeric ID sequence, linked appointments, exactly one backfilled pending approval and delay event across repeat startup; cancelled and rebooked legacy capacity, including release of a pending reservation | PASS |

The tested migration lineage is this repository's SQL schema, not an unrelated hospital-vendor database. No live HIS schema migration is included.

## PostgreSQL OpenAPI contract verification

`tests/postgres-openapi.test.mjs` reads the committed `docs/openapi.json`, verifies generation equality, compares the running API's served `/openapi.json`, and executes every documented versioned operation against PostgreSQL.

- **35/35** versioned `/v1` operations returned their documented success status and schema-valid JSON.
- All **29** secured operations rejected both missing bearer tokens (401) and invalid bearer tokens (403).
- All **16** operations with request bodies rejected invalid JSON objects (400).
- **119** response bodies, including positive and negative cases, were schema-validated. The validator explicitly implements the schema keywords used by this contract and fails if an unsupported keyword is introduced.
- Root operational `/health` and `/openapi.json` were also verified separately; they are outside the versioned business API.

The shared contract now explicitly documents maximum idempotency-key length and the generic 500 response. Request validation also rejects invalid numeric patient path IDs, empty directory/slot query values and invalid time-of-day values, aligning the exercised HTTP behavior with the specification. This is complete operation coverage with representative successful/error inputs; it is not a proof of every possible input permutation.

## Focused module review

| Area | Code and checks | Findings / disposition |
|---|---|---|
| Scheduling | `apps/api/persistence/postgres-scheduling.mjs`, `apps/api/hospital/synthetic-adapter.mjs` | Active-slot partial unique index, transaction-scoped retry records and appointment row locks protect reservations. Review found a legacy pending-reschedule response mismatch; fixed to retain `PENDING` in both the response and storage, with a regression assertion. Expired slots excluded. |
| Diagnostic workflow | `apps/api/hospital/diagnostic-scheduling.mjs`, `apps/api/hospital/report-delay-notifications.mjs` | Order lock serializes report, approval, review change and cancellation. Both linked reservations commit together; review timing is checked against current readiness; stale approval cannot authorize movement. Upgrade backfill tested. |
| Cancellation | `005-cancellation.sql`, scheduling and diagnostic cancellation handlers | Patient ownership, explicit consent, time cutoff, preserved history, slot release, both-or-selected scope, staff follow-up and concurrency behavior tested. No duplicate cancellation event. |
| Notification routing | `apps/api/persistence/appointment-notifications.mjs`, `apps/api/hospital/report-delay-notifications.mjs`, `apps/web/notification-worker.mjs` | Claims lock the event/order and use PostgreSQL's clock for lease decisions after the review correction; consent and current event are rechecked before dispatch. Older confirmation messages are suppressed after cancellation, and committed receipts prevent replay. Report routing supports opted-in WhatsApp/SMS and callback fallback. |
| Access and API contracts | `apps/api/persistence/postgres-access.mjs`, `apps/api/server.mjs`, shared contracts | Verified session ownership, challenge expiry/use limits, staff role/assignment access and contract checks pass. Fixed-code OTP and seeded staff/service credentials are development fixtures. |
| Hospital integration | `packages/contracts/hospital-adapter.ts`, `apps/api/hospital/synthetic-adapter.mjs` | Synthetic adapter contract operations exercised. External mapping, capability, reconciliation, and transaction boundary are documented in [hospital adapter boundary](hospital-adapter-boundary.md). No real hospital service was contacted. |

## Scope of the evidence

All checks above passed against real PostgreSQL with synthetic hospital data. Live Twilio voice/OTP, real Meta or SMS delivery, a real hospital adapter, deployment-level capacity/outage testing and end-to-end calls still depend on the respective live integration environments. This record supports the evaluator's PostgreSQL integration review and does not assert production or live-call acceptance. The branch can be submitted for evaluator review after these changes are committed.
