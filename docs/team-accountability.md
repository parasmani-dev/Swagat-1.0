# Swagat 1.0 team accountability

The shared baseline is on `main`. Each owner works from a feature branch, opens a pull request, and attaches acceptance evidence before merging.

## Parasmani

- Add Meta credentials to deployment, create approved WhatsApp templates, configure the webhook, and run opted-in and opted-out tests with a real test number.
- Definition of done: no message without opt-in, one event creates at most one message, delivery status is recorded, and private details require verification.

## Vernit

- Connect the Twilio inbound number to the phone-agent WebSocket, implement live audio interruption and hang-up behavior, apply rate limiting, and connect supervisor escalation.
- Definition of done: a handset completes the test call with the browser closed, interruption preserves state, rate limiting returns the approved fallback, and escalations have call ID, priority, owner, and status.

## Ayush

- Port the scheduling service, reservation persistence, adapter contract, and migrations. Connect patient registration and verification, preserve idempotent booking and the scan → report → review flow, and add staff permissions.
- Definition of done: concurrent requests cannot claim one slot, retries do not duplicate appointments, confirmed and pending states are accurate, and triage sees assigned cases only.

## Shared integration order

1. Merge reviewed backend and phone pull requests into `main`.
2. Run handset → verification → booking.
3. Run portal → booking → WhatsApp.
4. Run supervisor → triage assignment and emergency handoff.
5. Run the full suite and attach evidence to the pull request.
