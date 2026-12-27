# Browser voice memory

The browser agent uses the last ten non-identity exchanges plus structured booking state. Appointment readbacks are excluded from the exchange list. The classifier may request a lookup but only the verified API supplies the answer. A proposed slot never counts as a confirmed appointment.

## Across calls

The browser service reads and updates `/v1/voice/memory` with a patient bearer token and the matching voice call header. Portal sessions cannot use it. The API derives the patient from the verified call. PostgreSQL migration 012 adds one summary per patient. Mock mode retains it only until the API restarts.

The summary holds the latest consultation step, department, doctor, date, clock preference and last confirmed slot references when known. The API verifies references against the patient's confirmed appointments on write. Lookups check current records again. The summary contains no transcripts, recordings, PINs, credentials or prior consent. It expires 30 days after the latest write. PostgreSQL purges expired summaries on the next save.

After fresh verification, ask to continue an unfinished booking. The browser reloads slots and asks for confirmation again. Diagnostic pairs can be recalled but unfinished scans must start from the order workflow. If multiple appointments exist without a remembered reference, the agent offers up to three by scheduled date, latest first.

## Browser demo scope

The default Care profile supplies the browser's doctors, locations, consultation slots and diagnostic data through the API. The schedule uses the original CSV slot IDs and dates. The legacy fixture requires the explicit `legacy-test` profile.

The browser can book one eligible existing diagnostic order as a scan and review pair. Use the patient portal to choose among multiple orders or replace an existing review. Emergency information is read-only.

For browser calls that request staff, the PostgreSQL-backed operations dashboard at `/hospital` shows call start and disconnect alongside request, assignment, acceptance and resolution timestamps. Nurse acceptance means responsibility for the case. Browser handoffs use the case queue. An interrupted server may leave the disconnect time unknown. The dashboard records these events for calls that create a handoff case.

## Offline evaluation

Run from the repository root in the browser agent Python environment.

- `python -m unittest discover -s tests -p "*_test.py"`
- With an isolated PostgreSQL TEST_DATABASE_URL, run `npm test`.
- Set MEMORY_SEED to an integer to vary the 90 simulated call sequences. The separate 324 follow-ups are shuffled in a repeatable order.

The rehearsals send synthetic audio frames through the browser WebSocket with scripted transcripts and model decisions. They exercise state handling, interruptions, corrections and appointment writes. They do not measure real speech or live model accuracy. The database tests independently exercise persistence, authorization and expiration.
