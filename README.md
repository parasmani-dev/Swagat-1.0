# Swagat 1.0

Phone-first patient access. A patient dials a Twilio number. The phone agent uses shared patient, appointment and escalation workflows. The PWA gives patients self-service and the web staff desk gives staff a queue. WhatsApp consumes confirmed appointment events.

## Run the local starter

Use Node 24.22.3 or later. This starter uses built-in Node modules and runs without an install.

```powershell
npm test
npm run dev
# In a second terminal
npm run dev:phone
```

- Mock API and contract at `http://127.0.0.1:4100/openapi.json`. Endpoints use the `/v1` prefix.
- Twilio form webhook fixture at `POST http://127.0.0.1:4101/twilio/inbound`.
- `docs/openapi.json` is generated from `packages/contracts/index.mjs`. Run `npm run contracts` after editing the shared contract, then run `npm test`.
- All mock state lives in memory and resets on restart. Dates, phone numbers, tokens and records are synthetic.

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

### WhatsApp Phase 2

`apps/web/meta-whatsapp.mjs` is the provider adapter. It sends approved template messages to Meta's Graph API, validates the recipient format, passes the event ID as the idempotency key, and verifies Meta's `X-Hub-Signature-256` webhook signature. `apps/web/notification-worker.mjs` consumes appointment events, checks WhatsApp opt-in, sends the template, and records the delivery result. Keep Meta credentials in environment variables and use `createMockWhatsAppSender` for local tests.

The current Meta test setup uses these parameter-free Utility templates in `en_US`: `swagat_appointment_confirmed`, `swagat_appointment_rescheduled`, `swagat_appointment_cancelled`, and `swagat_report_delayed`. Portal URLs and template variables are intentionally deferred until the patient portal is deployed.

## Team branches

| Owner | Start with | Branch |
|---|---|---|
| Vernit | `apps/phone-agent` and the staff route area under `apps/web`. Implement inbound media, barge-in and transfer, then connect to the mock escalation queue. | `feat/phone-agent` |
| Ayush | `apps/api` and `packages/contracts`. Port the scheduling slice and persistence, preserve the existing report-dependent review change, and replace fixture identity and staff permissions. | `feat/patient-scheduling` |
| Parasmani | `apps/web` patient route area and notification integration. Use the server-side API client, appointment events and opt-in endpoint to build the portal and WhatsApp follow-up. | `feat/portal-whatsapp` |

## Integration order

1. Review the API and fixture examples as a team. Agree on verified patient sessions, confirmed vs pending bookings, escalation ownership, and notification event IDs.
2. Connect real inbound Twilio media in a development environment. Implement validated provider requests and the media WebSocket before configuring the number. The current loopback fixture emits TwiML with a deliberately non-routable stream destination.
3. Connect phone → verify → book. Confirm that the operation succeeds from a handset with the browser closed.
4. Connect booking event → WhatsApp test recipient → authenticated portal. Deduplicate sends by event ID and check opt-in at send time.
5. Connect supervisor assignment and triage acceptance. Define the hospital's emergency route and track actual call transfer separately from staff acceptance.

The API and phone fixture bind to loopback. Fixture OTPs and service tokens are development-only. Keep the mock servers private. Database persistence, live voice, real verification, WhatsApp delivery, and the web screens are integration workstreams.

## Reuse from the existing Swagat

- Ported the TwiML Connect/Stream helper from `packages/integrations/src/telephony/twilio/twilio-twiml.ts`.
- Retained the hospital adapter types in `packages/contracts/hospital-adapter.ts` for the hospital-system integration.
- For the next backend PR, use the previous `hospital-scheduling.service.ts`, `scheduling-contracts.ts`, `persistence/postgres-scheduling.ts` and reservation migration as a group. Their repository, schema, and policy dependencies come with the port.
- For inbound voice, evaluate the previous `twilio-media-stream.ts` and `packages/voice-engine` with their tests. Patient calls enter through Twilio, and the web workspace handles self-service and staff work.
