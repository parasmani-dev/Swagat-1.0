# WhatsApp on the existing SWAGAT portal

Deploy this change to the existing `swagat-1-0` Render service from `main` using
its existing `npm start` command. `swagat-1-0-1` is the browser voice service;
it does not need WhatsApp credentials or a redeploy for this change.

## Render environment

Set these exact keys on `swagat-1-0`, entering secret values privately:

| Key | Value / source |
| --- | --- |
| `SWAGAT_NOTIFICATION_MODE` | `meta` |
| `META_WHATSAPP_ACCESS_TOKEN` | Existing valid token from SWAGAT's Meta app, WhatsApp > API Setup. If expired, generate a fresh test token there. |
| `META_WHATSAPP_PHONE_NUMBER_ID` | `1470352782834699`; confirm against the selected test number in WhatsApp > API Setup. This is an ID, not the displayed telephone number. |
| `META_WHATSAPP_API_VERSION` | `v27.0` |
| `META_WEBHOOK_VERIFY_TOKEN` | Reuse the private verify token from the working local setup, or generate a fresh random secret and enter exactly the same value in Meta's webhook form. This is chosen by you, not issued by Meta. |
| `META_APP_SECRET` | Meta app > App settings > Basic > App secret > Show. Use SWAGAT app `1465420989996946`. |
| `APP_ORIGIN` | Keep `https://swagat-1-0.onrender.com` |
| `OPENAI_API_KEY` | Privately reuse the existing voice service's OpenAI key on the portal service too. Render services do not share environment variables automatically. |
| `SWAGAT_OPENAI_MODEL` | Copy the voice service's current model, e.g. `gpt-4.1-mini`. WhatsApp does not select a replacement model. |
| `SWAGAT_WHATSAPP_LLM_DAILY_LIMIT` | `10` for a small test budget; `0` disables model calls. Default `0`, hard maximum `100`. |

Keep `DATABASE_URL` and the existing browser voice and Exotel settings unchanged.
No Redis, new phone number, billing setup, or app publication is needed.
`SWAGAT_SERVICE_TOKEN` and
`SWAGAT_DEMO_PASSWORD` are not required by this account-backed startup path:
workers use the backend's existing private token inside the process.

The API Setup test token expires. A deployed service does not renew it; replace
it privately in Render when necessary. Keep the existing test number and only
use verified test recipients. No secret belongs in Git, screenshots, or chat.

## Deploy and connect Meta

1. Merge the WhatsApp PR into `main`. In Render, deploy `main` on `swagat-1-0`.
2. Configure the environment above and wait for a successful deployment.
3. Open `/health` on the portal and confirm it is healthy. Before editing Meta,
   test the challenge endpoint with a URL-encoded verify token using a private
   API client: GET `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=swagat-check`.
   Expect HTTP 200 with `swagat-check`. Keep the URL and token out of evidence.
4. In the existing Meta app's WhatsApp webhook configuration, set the callback to
   `https://swagat-1-0.onrender.com/webhooks/whatsapp` and the matching verify token.
   Click Verify and save; keep the `messages` field subscribed. Retain the existing
   WABA subscription for `1184568911055953`. Keep ngrok until this endpoint works.
5. Send HELLO, BOOK, or REPORT from a verified test handset to Meta's displayed
   test number. Also try "I want to book an appointment", "Please change my
   appointment", or "mujhe appointment badalna chahiye". Expect guidance and the
   patient portal URL; a short follow-up preserves the administrative intent.
6. In the patient portal, sign in as a fictional patient whose registered mobile
   is that verified recipient. In **WhatsApp notifications**, check **Send me
   WhatsApp updates**, click **Save notification preference**, reload, and confirm
   the checkbox remains selected. Then book and confirm an appointment.
   Expect `swagat_appointment_confirmed`. A confirmed reschedule or cancellation
   uses its respective approved template. A qualifying report-delay event uses
   `swagat_report_delayed`. Turn off and save the checkbox before a separate
   booking to verify that an opted-out event produces no notification. Previously
   dispatched messages cannot be recalled by withdrawing consent.
7. Check private backend records for the provider message ID and delivery status.
   Do not expose recipient numbers, message contents, tokens, or patient records in logs.

## Behavior and limits

Incoming messages and signed delivery statuses now reach the account application
before browser login checks. Meta signatures and the configured phone-number ID
are checked. Replies guide the sender into the authenticated portal; they do not
book, change appointments, retrieve private records, or provide medical advice.
STOP and UNSUBSCRIBE receive no automated reply; existing portal consent remains
authoritative for appointment/report notifications. This change does not add a
WhatsApp consent-update command or a booking engine separate from the portal.

The existing appointment and report workers start automatically in Meta mode and
stop before the internal API/database are closed. They use existing indexed
pending-event queries, consent checks, claims, template mappings and delivery
tracking. Notification claims/statuses and incoming reply claims are database-backed.
No provider exactly-once guarantee is assumed for free-text replies.

## Sanitized intent assistant and usage limits

OpenAI classifies administrative intent; it cannot execute appointment writes or
access patient records. Booking and rescheduling finish in the existing verified
portal. English, Hindi and Hinglish requests have deterministic fallback when
OpenAI is disabled, exhausted, times out or fails. Output must be one of six fixed
labels; all user-facing text comes from SWAGAT and cannot invent booking success.

Raw messages/history never leave SWAGAT for OpenAI or enter the chat tables.
Only up to 32 distinct allowlisted administrative words and the previous intent
are sent. Credential-bearing turns, digits, contact details and recognized medical
requests bypass the model. Context is an intent label keyed by a sender HMAC,
expires after 30 minutes, and contains no identity or verified-patient session.

The existing OpenAI Chat Completions API uses `store:false`, a 32-token output cap,
a 4-second timeout, and no retries. The prompt is fixed and input vocabulary-bounded.
PostgreSQL enforces a global rolling 24-hour call budget and at most 5 model calls
per sender per hour. Failed calls still consume quota. Restarts do not reset it.
A budget of 10 allows at most 320 requested output tokens plus the bounded input
prompts per window. Existing API credits are consumed; this is not a promise that
API usage is free. Set the budget to `0` to make no model calls, and keep existing
project spending controls. Voice API use is outside the WhatsApp-specific limit.

Inbound replies are limited to 20 per sender per minute. Message claims survive
restarts and are kept for 30 days. Definite send failures are retryable; ambiguous
timeouts remain held to avoid duplicates and need staff reconciliation. A crash
after claiming but before sending also requires reconciliation. The new idempotent
migration adds chat bookkeeping only, with periodic expiry cleanup. No Redis or
replacement patient, appointment, identity or voice state machine is introduced.

## Local regression checks

Run `npm run build` and `npm test`. Set `TEST_DATABASE_URL` to a disposable local
PostgreSQL database to include persistence and authorization checks; never use
the deployed database. With Playwright installed, run
`node tests/whatsapp-consent-browser.cjs` against that same disposable database to
verify the password gate, opt-in, opt-out and reload behavior in a mobile browser.
