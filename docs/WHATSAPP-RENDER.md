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

Keep `DATABASE_URL` and the existing browser voice and Exotel settings unchanged.
No OpenAI key, Redis, new phone number, billing setup, or app publication is needed
for this deterministic reply integration. `SWAGAT_SERVICE_TOKEN` and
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
   test number. Expect a generic reply containing the patient portal URL.
6. In the patient portal, sign in as a fictional patient whose registered mobile
   is that verified recipient, enable WhatsApp consent, and confirm an appointment.
   Expect `swagat_appointment_confirmed`. A confirmed reschedule or cancellation
   uses its respective approved template. A qualifying report-delay event uses
   `swagat_report_delayed`. An opted-out patient must receive no event notification.
7. Check private backend records for the provider message ID and delivery status.
   Do not expose recipient numbers, message contents, tokens, or patient records in logs.

## Behavior and limits

Incoming messages and signed delivery statuses now reach the account application
before browser login checks. Meta signatures and the configured phone-number ID
are checked. Replies guide the sender into the authenticated portal; they do not
book, change appointments, retrieve private records, or provide medical advice.
STOP and UNSUBSCRIBE receive no automated reply; existing portal consent remains
authoritative for appointment/report notifications. This change does not add a
WhatsApp consent-update command or conversational AI engine.

The existing appointment and report workers start automatically in Meta mode and
stop before the internal API/database are closed. They use existing indexed
pending-event queries, consent checks, claims, template mappings and delivery
tracking. Existing notification claims/statuses are database-backed. Incoming
chat reply deduplication is bounded and in memory; it does not survive a restart.
No provider exactly-once guarantee is assumed for free-text replies.
