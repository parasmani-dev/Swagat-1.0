# Swagat 1.0

For the team rollout, start with the [release checklist](docs/TEAM-RELEASE.md). It covers repository access, the default Render Blueprint, Neon settings, and the shared fictional-data accounts.

## Account-backed Neon stack

Supervisor and patient accounts use the same Care dataset and PostgreSQL records as appointments. Patients sign in with a patient ID and password; staff use email and password. New patient access starts with password `123456` and requires a password change before private records open. Set `DATABASE_URL`, `APP_ORIGIN` and a private first-supervisor `SUPERVISOR_SETUP_CODE`, then run `npm start`. See [Neon deployment](docs/NEON-DEPLOYMENT.md) and the default `render.yaml`. For the shared fictional-data demonstration, enable `SWAGAT_DEMO_ACCOUNTS=true`; the seven [shared demo logins](docs/DEMO-ACCOUNTS.md) work on Neon. Supervisors issue access for existing patient IDs and invite staff by email. Calling remains inactive. The [future Excel editor boundary](docs/SLOT-INTEGRATION.md) uses the existing validated slot API; no external sheet is connected yet.

## Frontend deployment preview

Run `npm ci --omit=dev`, `npm run build`, then `npm start`. Without `DATABASE_URL`, this starts only the frontend, listens on the host-provided `PORT`, and needs no database or voice credentials. With `DATABASE_URL`, it starts the account-backed application described above. The main page, patient portal, reception dashboard and nurse workspace share the reference design and light/dark theme. **080 4027 0332** is displayed, but both phone and browser calling remain inactive placeholders.

See [Frontend deployment](docs/FRONTEND-DEPLOYMENT.md) for hosting, route checks and optional later API integration. Use `render.frontend.yaml` for the frontend-only service. The existing credentialed notification/database runtime is preserved under `npm run start:integrated` and `render.integrated.yaml`.

## Project documents

- [PRD](docs/PRD.md) — product scope, journeys, and safety requirements
- [TDD](docs/TDD.md) — contracts, components, security, reliability, and test gates
- [Architecture](docs/ARCHITECTURE.md) — system boundaries and integrations
- [Project status](docs/PROJECT-STATUS.md) — completed work, ownership, and next steps

Phone-first patient access. The live phone demo uses an Exotel test number and Pipecat to send help requests to the mock staff queue. A Twilio fixture is also available for local development. The PWA gives patients self-service, and WhatsApp consumes confirmed appointment events.

## Run the local starter

Use Node 24.22.3 or later. The in-memory starter uses built-in Node modules. Run `npm ci` for PostgreSQL mode.

```powershell
npm test
npm run dev
# In a second terminal
npm run dev:phone
```

- Mock API and contract at `http://127.0.0.1:4100/openapi.json`. Endpoints use the `/v1` prefix.
- Twilio form webhook fixture at `POST http://127.0.0.1:4101/twilio/inbound`.
- `docs/openapi.json` is generated from `packages/contracts/index.mjs`. Run `npm run contracts` after editing the shared contract, then run `npm test`.
- Without DATABASE_URL, mock state lives in memory and resets on restart. Dates, phone numbers, tokens and records are synthetic.

### Hear the Swagat greeting on a test call

1. Run `npm ci` from the repo root. Start an HTTPS tunnel to the phone agent on port `4101` (for example, `ngrok http 4101`).
2. In the gitignored `.env` file, set `TWILIO_AUTH_TOKEN` to your Twilio account's Auth Token and `TWILIO_VOICE_WEBHOOK_URL` to the tunnel's HTTPS URL followed by `/twilio/inbound`.
3. Run `node --env-file=.env apps/phone-agent/server.mjs`.
4. On your voice-capable Twilio test number, set **A call comes in** to **Webhook**, enter that exact URL, select **HTTP POST**, and save. Dial the number to hear “Hello! Welcome to Swagat.”

Twilio reads a fixed greeting for this first test. It hangs up after speaking. The API and web app can stay closed.

### Run the Exotel handset demo

**Local demo only.** Exotel help requests create synthetic cases in the mock API using `mock-service`. The supervisor and triage pages use `mock-supervisor` and `mock-triage` on the server. Use test callers and synthetic data. Before any non-local deployment, connect both desks to Swagat’s existing staff authentication and role authorization flow. Expose only the phone-agent port through the tunnel.

You need Node, Python 3.11 or later, [uv](https://docs.astral.sh/uv/getting-started/installation/), ngrok, and an Exotel test number with the **Voicebot** applet available. Use two phones. One dials the Exotel number and the other is an Exotel-verified user in a group for the demo nurse. Sign in to that user in Exotel and make sure their availability is **ON**.

#### 1. Prepare the demo files on Windows

Download and unpack the [small Indian English Vosk model](https://alphacephei.com/vosk/models) so the model folder is `$env:TEMP\swagat-exotel-demo\vosk-model-small-en-in-0.4`. The files and demo settings below live outside the repo.

From the repo root in **Windows PowerShell** (`powershell.exe`), run:

```powershell
$demo = Join-Path $env:TEMP 'swagat-exotel-demo'
New-Item -ItemType Directory -Path $demo -Force | Out-Null

# Keep this file for repeat runs so the dashboard URLs stay valid.
$settings = Join-Path $demo 'demo.env'
if (-not (Test-Path -LiteralPath $settings)) {
    @(
        "EXOTEL_GREETING_ROUTE_TOKEN=$([guid]::NewGuid().ToString('N'))"
        "SWAGAT_TRANSFER_OUTCOME_TOKEN=$([guid]::NewGuid().ToString('N'))"
        'SWAGAT_ENABLE_MOCK_STAFF=1'
    ) | Set-Content -LiteralPath $settings -Encoding ascii
}

Add-Type -AssemblyName System.Speech
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
    8000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono)
function Write-DemoGreeting($filename, $text) {
    $voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
        $voice.SetOutputToWaveFile((Join-Path $demo $filename), $format)
        $voice.Speak($text)
    } finally {
        $voice.Dispose()
    }
}
Write-DemoGreeting 'greeting.wav' 'Hello! Welcome to Swagat. You can call us for help with appointments, hospital services, or speaking to a member of the team. How can I help you today?'
Write-DemoGreeting 'rate-limit.wav' 'Please try again later.'
```

#### 2. Start the demo

Run each command in a separate PowerShell terminal from the repo root. Keep all four running.

```powershell
# Terminal 1: mock API
node apps/api/server.mjs

# Terminal 2: supervisor and triage pages
node --env-file="$env:TEMP\swagat-exotel-demo\demo.env" apps/web/server.mjs

# Terminal 3: Pipecat and Exotel phone agent
$demo = Join-Path $env:TEMP 'swagat-exotel-demo'
uv run --env-file (Join-Path $demo 'demo.env') --script apps/phone-agent/exotel_greeting.py (Join-Path $demo 'greeting.wav') --vosk-model (Join-Path $demo 'vosk-model-small-en-in-0.4') --handoff --rate-limit-audio (Join-Path $demo 'rate-limit.wav')

# Terminal 4: public tunnel for the phone agent only
ngrok http http://127.0.0.1:5002
```

Keep the mock API and staff pages on localhost. Use the same `demo.env` in terminals 2 and 3 so the web server can read transfer outcomes.

#### 3. Set up the Exotel flow

Open your test number's call flow in **App Bazaar**. Replace `HOST` with the hostname ngrok shows and `TOKEN` with the value of `EXOTEL_GREETING_ROUTE_TOKEN` from `demo.env`. Keep the URLs private.

1. Set **Voicebot** to `wss://HOST/exotel/TOKEN`. Leave call recording unchecked.
2. Under **Voicebot → Next**, add a **Passthru** with URL `https://HOST/exotel/TOKEN/handoff`. Leave **Make Passthru Async** unchecked. Under **200 OK**, add **Connect** and select the demo nurse's group. Under **anything else**, add **Hangup**.
3. Inside **Connect → If nobody answers**, select the **Go to** radio button. Add a second **Passthru** there with URL `https://HOST/exotel/TOKEN/transfer-result`. Leave **Make Passthru Async** unchecked and put **Hangup** under both response branches. Save the flow. [Exotel Passthru guide](https://support.exotel.com/support/solutions/articles/48283-working-with-passthru-applet)

#### 4. Test from a handset

1. Dial your Exotel test number from the caller phone. Interrupt the greeting with “Wait, I need help,” pause briefly, and stay on the line.
2. Refresh the [supervisor queue](http://127.0.0.1:4173/staff). The new **OPEN** case shows the recognized help phrase. Assign it to the demo nurse, then click **Accept case** in the [triage desk](http://127.0.0.1:4173/triage) within 60 seconds of the help request.
3. **Answer test.** Pick up the nurse phone and confirm both phones can hear each other.
4. **No-answer test.** Repeat with a fresh call. Let the nurse phone ring out while the caller stays connected. Once the call ends, refresh the supervisor queue. The same case should show **ACCEPTED · Transfer: No answer**.
5. **Rate-limit test.** Wait a full minute, then dial six times from the same caller phone within 60 seconds. Hang up as soon as each of the first five greetings starts. The sixth call should play “Please try again later” and end.

The demo recognizes a small set of English help phrases and uses mock cases. Restarting the mock API clears its cases. Restarting the phone agent clears its rate-limit history and transfer outcomes.

#### Runtime smoke test

From the repo root, run `uv run --script tests/exotel_smoke.py` and `npm test`. The Python smoke test runs the FastAPI WebSocket and Pipecat pipeline with generated PCM audio, scripted Vosk recognition results, and simulated Exotel callbacks. It needs no provider account or API credentials. For a live check with the actual Vosk model and the generated greeting and fallback WAVs, follow the handset test above. On ring-out, the Exotel Passthru sends the call ID and `DialCallStatus=no-answer`. The supervisor queue should show the outcome only on that call's accepted case.

### Try a booking in PowerShell

```powershell
$swagatApi = 'http://127.0.0.1:4100/v1'
$challenge = Invoke-RestMethod "$swagatApi/verification/challenges" -Method Post -ContentType 'application/json' -Body '{"patientId":"100001"}'
$session = Invoke-RestMethod "$swagatApi/verification/confirm" -Method Post -ContentType 'application/json' -Body (@{ challengeId = $challenge.challengeId; code = '123456' } | ConvertTo-Json)
Invoke-RestMethod "$swagatApi/appointments" -Method Post -ContentType 'application/json' -Headers @{
  Authorization = "Bearer $($session.accessToken)"
  'Idempotency-Key' = 'starter-book-slot-1'
} -Body '{"slotId":"slot-1","confirmedByPatient":true}'
Invoke-RestMethod "$swagatApi/notifications/events" -Headers @{ Authorization = 'Bearer mock-service' }
```

Patient `100001` has WhatsApp opt-in and `100002` has opted out. Use `mock-service` for agent escalation and notification calls, `mock-supervisor` to assign, and `mock-triage` to accept an assigned case. Fixture details are in `fixtures/hospital.json`.

### Synthetic hospital dataset

`fixtures/hospital.json` contains four departments, 20 fictional doctors with designations, two active triage nurses with department assignments, and 10 fictional registered patients. Patient records include a department and a synthetic history reference. Each doctor has deterministic 30-minute slots within January 14–25, 2030, in UTC+05:30. These are fixed test dates.

Phone numbers use the North American reserved 555-0100–0199 fictional range. Staff tokens are local test tokens only. Names and records were created for this dataset without using hospital records. PostgreSQL persists patient history and department references alongside patient records. Existing database records are preserved on startup, so use a fresh test database to inspect the new seed data.

The dataset also includes linked encounters, patient histories, service definitions, clinician coverage, diagnostic orders and sample scheduling and triage scenarios. See the [dataset guide](docs/synthetic-hospital-dataset.md) for field meanings and runtime limitations.

### WhatsApp Phase 2

`apps/web/meta-whatsapp.mjs` is the provider adapter. It sends approved template messages to Meta's Graph API, validates the recipient format, passes the event ID as the idempotency key, and verifies Meta's `X-Hub-Signature-256` webhook signature. `apps/web/notification-worker.mjs` consumes appointment events, checks WhatsApp opt-in, sends the template, and records the delivery result. Keep Meta credentials in environment variables and use `createMockWhatsAppSender` for local tests.

For the Meta test number, set `META_WEBHOOK_VERIFY_TOKEN` to a random value you choose and `META_APP_SECRET` to the secret of the same Meta app in your local `.env` file. Run `npm run dev:whatsapp-webhook` from the repo root. It listens on `127.0.0.1:4174` by default (`META_WEBHOOK_PORT` overrides it) and serves only `/webhooks/whatsapp`.

Run `ngrok http http://127.0.0.1:4174` or `cloudflared tunnel --url http://127.0.0.1:4174` in a second terminal. In the Meta app's WhatsApp webhook configuration, set the callback URL to `https://<tunnel-host>/webhooks/whatsapp`, enter the same verify token, verify and save, then subscribe to the `messages` field for incoming messages and delivery statuses. The receiver logs event counts for local testing, with in-memory deduplication. Use only verified test recipients.

The current Meta test setup uses these parameter-free Utility templates in `en`: `swagat_appointment_confirmed`, `swagat_appointment_rescheduled`, `swagat_appointment_cancelled`, and `swagat_report_delayed`. Portal URLs and template variables are intentionally deferred until the patient portal is deployed.

## Team branches

| Owner | Start with | Branch |
|---|---|---|
| Vernit | `apps/phone-agent` and the staff route area under `apps/web`. Implement inbound media, barge-in and transfer, then connect to the mock escalation queue. | `feat/phone-agent` |
| Ayush | `apps/api` and `packages/contracts`. Port the scheduling slice and persistence, preserve the existing report-dependent review change, and replace fixture identity and staff permissions. | `feat/patient-scheduling` |
| Parasmani | `apps/web` patient route area and notification integration. Use the server-side API client, appointment events and opt-in endpoint to build the portal and WhatsApp follow-up. | `feat/portal-whatsapp` |

## Integration order

1. Review the API and fixture examples as a team. Agree on verified patient sessions, confirmed vs pending bookings, escalation ownership, and notification event IDs.
2. Run the Exotel handset demo with mock data. The Twilio media path still needs a live WebSocket integration. Its loopback fixture emits TwiML with a deliberately non-routable stream destination.
3. Connect phone → verify → book. Confirm that the operation succeeds from a handset with the browser closed.
4. Connect booking event → WhatsApp test recipient → authenticated portal. Deduplicate sends by event ID and check opt-in at send time.
5. Connect supervisor assignment and triage acceptance. Define the hospital's emergency route and track actual call transfer separately from staff acceptance.

The API and phone fixture bind to loopback. Fixture OTPs and service tokens are development-only. Keep the mock servers private. Database persistence, patient verification, conversational booking, WhatsApp delivery, and production staff screens are integration workstreams.

## Reuse from the existing Swagat

- Ported the TwiML Connect/Stream helper from `packages/integrations/src/telephony/twilio/twilio-twiml.ts`.
- Retained the hospital adapter types in `packages/contracts/hospital-adapter.ts` for the hospital-system integration.
- For the next backend PR, use the previous `hospital-scheduling.service.ts`, `scheduling-contracts.ts`, `persistence/postgres-scheduling.ts` and reservation migration as a group. Their repository, schema, and policy dependencies come with the port.
- For inbound voice, evaluate the previous `twilio-media-stream.ts` and `packages/voice-engine` with their tests. Patient calls enter through Twilio, and the web workspace handles self-service and staff work.

### PostgreSQL booking milestone

Install dependencies with `npm ci`. Run PostgreSQL 16 locally, for example:

```powershell
docker run --name swagat-postgres -e POSTGRES_USER=swagat -e POSTGRES_PASSWORD=swagat_demo -e POSTGRES_DB=swagat -p 127.0.0.1:55432:5432 -d postgres:16
$env:DATABASE_URL = 'postgresql://swagat:swagat_demo@127.0.0.1:55432/swagat'
npm run dev
```

The API applies scheduling, access, and diagnostic migrations at startup. Without `DATABASE_URL`, the original in-memory mock runs. PostgreSQL mode persists patient registrations, bookings, retry results, appointment events and delivery receipts. Verification challenges, hashed session and staff tokens, staff roles, and escalation cases are also persisted. The default OTP provider and seeded staff tokens are synthetic development credentials. Keep this mode private and use demo patients only. The existing `/v1` contract and notification event shape are preserved.

Run the real-database concurrency test against a disposable development database (the test creates and drops its own isolated schema):

```powershell
$env:TEST_DATABASE_URL = 'postgresql://swagat:swagat_demo@127.0.0.1:55432/swagat'
npm test
```

The integration test races separate API servers for one slot, checks safe retries, tests verification and staff authorization across servers, and exercises diagnostic booking, report delays, review-only rescheduling and the synthetic adapter. Without `TEST_DATABASE_URL`, the PostgreSQL test is skipped.

### Shared backend integration

All existing API paths and the appointment event schema remain compatible. A verified patient can change their WhatsApp opt-in state using `PATCH /v1/notifications/consent/{patientId}` with a JSON boolean `whatsappOptIn`. The service reads current consent through the existing GET endpoint and can resolve an opted-in mobile using `GET /v1/notifications/recipient/{patientId}` immediately before sending. The recipient is null when consent is withdrawn. The appointment event itself carries no phone number. The synthetic hospital adapter implements the patient, order, availability, booking, reconciliation, report status and cancellation contract. Ordinary and linked bookings share the PostgreSQL slot ledger, so the same slot cannot be allocated twice. Appointment and event writes commit together. The adapter is internal; external hospital credentials and mapping are future integration work.

The diagnostic endpoints below require PostgreSQL mode. Use the existing verified patient session for patient operations and `mock-service` for synthetic report updates.

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/diagnostic-orders` | Patient's own orders and workflow status |
| GET | `/v1/diagnostic-orders/{orderId}` | Report and linked appointments |
| GET | `/v1/diagnostic-orders/{orderId}/slots` | Available scan/review slots, or eligible review replacements after booking |
| POST | `/v1/diagnostic-orders/{orderId}/book` | Reserve and confirm both with patient consent |
| POST | `/v1/diagnostic-orders/{orderId}/report` | Service updates administrative report status |
| POST | `/v1/diagnostic-orders/{orderId}/review/reschedule` | Patient-approved review-only slot change |

Example for patient `100001`, using `order-scan-1` and an authenticated patient token. After obtaining availability, the patient confirms both slots based on the supplied synthetic expected report time.

```json
{"scanSlotId":"scan-1","reviewSlotId":"review-1","expectedReadyAt":"2030-01-15T11:00:00+05:30","confirmedByPatient":true}
```

The booking call requires an `Idempotency-Key`. The expected time must follow the scan end and precede or equal the review start. The review is confirmed because the patient agrees. A synthetic report delay uses the service token and a body such as

```json
{"status":"DELAYED","expectedReadyAt":"2030-01-15T14:00:00+05:30","delayReason":"Synthetic delay"}
```

The response flags `reviewNeedsReschedule` if the review precedes the expected readiness. The original appointments stay reserved while the patient chooses. The response includes a durable `reviewApproval` containing its unique `approvalId` and status `AWAITING_PATIENT`. Obtain explicit agreement and call the review reschedule endpoint with a fresh `Idempotency-Key` and body such as `{"slotId":"review-2","approvalId":"<current approvalId>","confirmedByPatient":true}`. A patient who signs in again or returns by phone can use that same pending request. A changed report estimate invalidates the old approval ID; refresh the order and ask for consent again. The scan and review appointment IDs remain the same, only the review slot changes, and one `appointment.rescheduled` event is committed for that review. When the report is ready, submit `{"status":"READY","actualReadyAt":"2030-01-15T14:45:00+05:30"}` using the service token. The report update never contains clinical findings.

### Twilio verification handoff

The backend owns the challenge lifecycle, per-patient initiation limit, three verification attempts, five-minute challenge expiry, single-use confirmation, and one-hour bearer session expiry. The PostgreSQL API accepts an injected provider implementing these asynchronous methods:

```js
const verificationProvider = {
  async start({ mobile, challengeId }) {
    // Return the provider's opaque verification reference after requesting OTP delivery.
  },
  async verify({ mobile, reference, code }) {
    // Return true only after Twilio confirms this code for this recipient/reference.
  },
};
const server = await createPostgresApi({ verificationProvider, serviceToken, staff });
```

The teammate connecting Twilio supplies these methods and production staff/service credentials. Use the default fixed-code provider only with synthetic data. A staff record consists of `staffId`, `role`, and `token`; the database stores only a hash of the staff token. Seeded roles are supervisor, triage, reception and admin. Only the supervisor may assign an open case to an enabled triage nurse. Triage can see and change assigned cases only. Emergency priority is persisted separately from any actual telephony transfer, which belongs to the phone integration.

### Report delays after the original call

The report service can update the diagnostic order independently of any open call. The report transaction persists the new estimate, creates or supersedes the pending review approval, and writes a `report.delayed` event. Its payload includes `orderId`, `approvalId` (null if no slot change is needed), the updated readiness time, and the existing review appointment ID. Repeating the same delay does not create a second notification. No clinical findings, phone number, or OTP are included in the event.

Run the independent report notification worker in another terminal while the PostgreSQL API is running:

```powershell
$env:SWAGAT_NOTIFICATION_MODE = 'mock'
npm run dev:report-notifications
```

The worker polls every two seconds. Mock mode records synthetic delivery for WhatsApp and SMS, and creates real database callback cases when no messaging channel is permitted. It does not send any external messages. In deployment, run the worker continuously with `SWAGAT_NOTIFICATION_MODE=meta`, the existing Meta credentials and an approved `swagat_report_delayed` template. The approved message should instruct the patient to sign in to the portal or call Swagat again without including private report information. An SMS integration module can export `createSmsSender()` returning a `sendMessage({ recipient, body, idempotencyKey })` method with a `SENT` or `DELIVERED` result; configure its path through `SWAGAT_SMS_ADAPTER_MODULE`. The Twilio teammate supplies the live provider and sender configuration. Use only synthetic numbers in mock mode.

| API | Purpose |
|---|---|
| `GET /v1/diagnostic-orders/{orderId}` | Verified patient sees current pending approval and timing |
| `GET /v1/diagnostic-orders/{orderId}/slots` | Eligible replacement slots |
| `POST /v1/diagnostic-orders/{orderId}/review/reschedule` | Explicit patient approval using current approval ID and idempotency key |
| `GET /v1/notifications/preferences` | Verified patient checks WhatsApp and SMS consent |
| `PATCH /v1/notifications/preferences` | Verified patient sets both consent booleans |
| `GET /v1/notifications/report-delays/{eventId}/route` | Service resolves current allowed channel |
| `POST /v1/notifications/report-delays/{eventId}/claim` | Service obtains a five-minute delivery lease |
| `POST /v1/notifications/report-delays/{eventId}/callback` | Service queues one staff callback per delay event |
| `GET /v1/escalations/{caseId}/callback-contact` | Assigned triage nurse retrieves contact details for an active callback |

WhatsApp takes priority when enabled. SMS requires its own explicit consent (off by default). If neither is permitted, the SMS provider is unavailable, or the selected provider fails, a supervisor can assign a callback case through the existing escalation workflow. The callback's `callId` is a synthetic correlation identifier prefixed with `report-delay:`. Staff should verify the patient before discussing private information. The service rechecks consent and whether the original delay still applies immediately before sending. The worker uses a durable delivery lease and existing receipt API to suppress concurrent sends and replays after recorded delivery; an ambiguous provider failure still requires reconciliation or a staff callback. External provider delivery guarantees depend on the provider integration.

After a call ends, the patient can verify again and retrieve their diagnostic order regardless of the original session. The voice or portal client uses the current `approvalId`; it must obtain explicit patient agreement to the chosen slot. The approval, unchanged scan, changed review, and existing `appointment.rescheduled` event are committed together. The existing appointment notification worker consumes that confirmation. If the estimate changes again or the report recovers in time, an obsolete approval cannot be used. No review is automatically moved. The web client includes `diagnosticOrder`, `diagnosticSlots`, `approveReview`, and messaging consent methods for the portal teammate.

### Patient-approved appointment cancellation

For a returning patient, the voice or portal client can fetch `GET /v1/appointments` with the verified bearer token. The response includes the appointment ID, status, slot date/time, and kind (`CONSULTATION`, `SCAN`, or `REVIEW`). It also includes the diagnostic order ID for linked appointments. Present the active appointments to the patient and ask which one they want to cancel. Explicit confirmation is required before calling either cancellation endpoint.

| API | Purpose |
|---|---|
| `GET /v1/appointments` | List the verified patient's appointments, including cancellation history |
| `POST /v1/appointments/{appointmentId}/cancel` | Cancel an ordinary appointment |
| `POST /v1/diagnostic-orders/{orderId}/cancel` | Cancel the patient's chosen scan, review, or both |

For an ordinary appointment, send `{"confirmedByPatient":true,"expectedSlotId":"slot-1"}` with a new `Idempotency-Key`. The optional `expectedSlotId` is the slot shown to the patient when requesting confirmation; if it changed, the API returns `APPOINTMENT_CHANGED` and the agent should refresh and ask the patient again. A reason is optional (maximum 500 characters). The response preserves the appointment ID and slot history and changes status to `CANCELLED`. The slot is released for another patient in the same database transaction. A repeated attempt returns the existing cancellation result without producing duplicate events.

For a linked order, ask the patient whether they want to cancel the scan, review or both. Use `{"scope":"REVIEW","confirmedByPatient":true,"expectedReviewSlotId":"review-1"}` for a review-only cancellation. `SCAN` and `BOTH` are also supported; use `expectedScanSlotId` and/or `expectedReviewSlotId` for the slots presented when asking. The selected scope is recorded in the idempotency fingerprint.

- **SCAN:** cancel the scan and its unavailable report, preserve the review slot, and create one staff follow-up case (`requiresStaffFollowUp` and `staffFollowUpCaseId`). Only the assigned triage nurse can obtain the follow-up contact.
- **REVIEW:** cancel the review, preserve the scan and report, close any pending review approval, and suppress outdated review-delay notifications.
- **BOTH:** cancel both appointments atomically, release both slots, and close pending review approval. If an existing scan-only follow-up is no longer needed, the backend marks it inactive and updates the staff case summary.

Self-service cancellation is allowed before the scheduled start. If an appointment has started, or a diagnostic procedure/report is already in progress or complete, return `APPOINTMENT_STARTED` and offer staff assistance. The API does not partially cancel a two-appointment request if either selected appointment is ineligible. A cancelled appointment cannot be rescheduled; a new ordinary appointment can be booked, while a cancelled diagnostic order requires hospital/staff coordination for any replacement order. A cancellation does not delete booking history. Retry requests return their originally committed result, and `GET /appointments/{appointmentId}` provides the current state.

Every newly cancelled appointment writes one `appointment.cancelled` event to the shared event ledger. The existing WhatsApp notification worker recognizes the `swagat_appointment_cancelled` template and checks consent before sending; the notification teammate supplies the approved live template/provider. The voice agent can announce successful cancellation when the API returns `CANCELLED`, and must handle `409` responses (including stale slot confirmations and started appointments) without claiming success. The `createPatientApi` client exposes `appointments`, `cancelAppointment`, and `cancelDiagnostic` for the integration.

The PostgreSQL cancellation suite covers verified ownership, declined/missing confirmation, invalid request keys, stale slot confirmation, the start-time cutoff, repeat cancellations after fresh API startup, double-booking after release, pending reservation release, cancellation racing rescheduling or approval, all linked cancellation choices, callback access, consent-gated event delivery, and existing booking-history retention.

### Appointment notification replay protection

The notification worker checks current consent, appointment state, superseding events and recorded delivery before claiming an appointment event. Meta dispatch uses a non-expiring claim so a worker restart or an ambiguous provider response cannot trigger another send. Reconcile claimed events without a recorded provider message before deciding how to follow up. Mock workers retain the five-minute lease.

Run the PostgreSQL API, then run `npm run dev:appointment-notifications` and `npm run dev:whatsapp-webhook` with `SWAGAT_NOTIFICATION_MODE=meta` and the same server-side API URL and service token. The worker links Meta's message ID to the appointment event. The webhook stores signed statuses even when they arrive before that link. Repeated statuses converge on a single record, with `READ` and `DELIVERED` taking precedence over `FAILED` and `SENT`. The webhook forwards only the provider ID and delivery status to the private API.

For deployment, route only `/webhooks/whatsapp` on a stable HTTPS hostname to the loopback webhook listener. Register the stable URL in the existing Meta app with the configured verify token, retain the WABA and `messages` subscription, and confirm an actual signed status callback before retiring the temporary tunnel.

Availability and booking also reject expired slots in both mock and PostgreSQL modes. Existing appointment history remains queryable after the scheduled start.

### PostgreSQL review evidence

See [PostgreSQL integration and focused review evidence](docs/postgres-integration-evidence.md) for the full regression results, concurrent booking/cancellation/rescheduling and notification-claim checks, fresh and populated database migration tests, and OpenAPI operation coverage. The [external hospital adapter boundary](docs/hospital-adapter-boundary.md) identifies the synthetic-only behavior and requirements for a live hospital integration. The migration tests create and drop randomly named disposable databases, so the role in `TEST_DATABASE_URL` must be able to create and drop its own test databases as well as create isolated schemas.
