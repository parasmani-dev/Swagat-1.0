# Swagat account-backed deployment on Neon

Neon hosts PostgreSQL. Deploy the Node application separately on your application host. Both accounts and hospital operations use the same database; the browser never connects directly to Neon.

For the requested shared demonstration, see [Demo accounts and teammate access](DEMO-ACCOUNTS.md). The default `render.yaml` explicitly enables `SWAGAT_DEMO_ACCOUNTS=true`, provisioning the supervisor, nurse and five fictional patients with password `123456` on Neon. Set the flag to `false` for a non-demo service. These demo accounts are disabled when the flag is off; ordinary account registration retains the 12-character minimum.

## Application configuration

Use Node 24.22.3 or newer.

```sh
npm ci --omit=dev
npm run build
npm start
```

Set these private host environment variables:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon PostgreSQL connection string. Use the direct endpoint for this persistent Node service and startup migrations, with `sslmode=verify-full&channel_binding=require`. |
| `APP_ORIGIN` | Exact public HTTPS origin, e.g. `https://your-app.example`, without a path. Used to validate account requests and issue Secure cookies. |
| `SUPERVISOR_SETUP_CODE` | Random secret of at least 32 characters, used once to create the first supervisor. Never put it in browser code, a committed file, or an invitation URL. |
| `NODE_ENV` | `production` |
| `SWAGAT_DEMO_ACCOUNTS` | `true` to provision/enable the seven shared fictional-data accounts in `DEMO-ACCOUNTS.md`; `false` or unset for normal accounts only. |
| `PORT` | Usually supplied by the application host. |
| `SWAGAT_RECEPTION_PHONE` | Optional display value; default `080 4027 0332`. It remains inactive. |
| `SWAGAT_DEMO_CLOCK` | Optional synthetic-demo scheduling time: `2026-12-27T00:00:00Z`. Omit for real-time scheduling. |

See [Neon connection methods](https://neon.com/docs/connect/choose-connection), [connection security](https://neon.com/docs/connect/connect-securely), and [pooling limitations](https://neon.com/docs/connect/connection-pooling). This app uses `pg` with a bounded five-connection pool and does not disable certificate verification. The default deployment uses the `public` schema with `swagat_` table prefixes. Use the same Neon database/branch on restart; changing the URL to another branch selects different records.

The root `render.yaml` defines the application service with an external Neon connection; it does not provision Neon or request voice credentials. Create a Render Blueprint from the repo root and enter `DATABASE_URL` and the exact HTTPS `APP_ORIGIN` when prompted. Render only prompts for `sync: false` values when creating a Blueprint; for an existing Blueprint, set or update them in the service dashboard. Use the same origin that teammates open in their browsers, with no trailing path. The Blueprint generates `SUPERVISOR_SETUP_CODE`; keep that value private. `render.frontend.yaml` remains available for a frontend-only preview. The existing notification service is separately described by `render.integrated.yaml` and is not started by this stack.

## First supervisor and later accounts

1. Open `/reception`, choose **Create an account**, and enter name, email, a password of 12–128 characters and the setup code.
2. A fresh normal account database requires the setup code; startup fails with a configuration error before opening a listener if it is missing. Shared demo mode instead provisions its demo supervisor at startup. After the first active supervisor exists, that code can no longer create another account. Remove the setup code from your host environment after onboarding if desired; later restarts do not require it. Disabling demo mode excludes demo supervisors from normal bootstrap eligibility.
3. In reception, open **Account access** to invite another supervisor or a nurse by email, or issue access to an existing patient by patient ID. Confirm the patient's identity before providing the initial password privately.
4. Staff invitations are tied to an email and role, expire after 24 hours and can be consumed once. The private token is in the URL fragment, not the server request URL. Share links privately.
5. Nurses use `/nurse`. Their account is tied to the chosen nurse staff ID and can access only that nurse's assigned cases.

Patients can register at `/patient` with name, mobile and date of birth. Self-registration creates a **new** patient row and numeric ID in `swagat_patients`; it does not claim somebody else's seeded record by guessing an ID, phone or date of birth. Reception issues access to a seeded or existing patient by ID. New patient accounts start with password `123456` and must choose a private password of 12–128 characters before private records or appointments open. A new patient does not receive fabricated clinical orders or appointment history.

Patients can book, reschedule and cancel ordinary consultations. Rescheduling lists available times with the same doctor, asks for confirmation of the old and new time, preserves the appointment reference and uses an idempotency key for safe retries. The old slot is released only when the move commits. Slot conflicts leave the current appointment unchanged. Linked diagnostic reviews continue to use their existing order/approval workflow.

Patients log in with patient ID and password; staff log in with email and password. Passwords are hashed using Node's scrypt implementation with a unique random salt. Sessions are random opaque tokens stored hashed in PostgreSQL, delivered only in HttpOnly, Secure, SameSite cookies. Mutations check the configured origin and a per-session CSRF token. Login/registration/invitation requests are rate limited in PostgreSQL. Role and patient ownership checks run on the server independently of visible navigation. Logout revokes the active session. Sessions expire after one hour and survive an application restart within that period.

The deployed account gateway does not accept fixture staff tokens or the old `123456` challenge flow. Explicit shared demo mode retains `123456` for the seven listed fictional accounts; new patient accounts must change that initial password before viewing private data. No password or session bearer token is saved in localStorage. Staff email ownership verification and password recovery are **not** provided without a separately configured delivery workflow. Establish identity verification and recovery before a real-patient pilot.

## Dataset and availability

The tested Care backend from PR #9 is now included in this checkout. Deployment no longer relies on a sibling PR checkout. The seed comprises 16 doctors, 3,162 canonical roster slots, hospital directory records, fictional patients and existing diagnostic examples. Startup runs idempotent database migrations and inserts only missing seed records. It does not clear accounts, reset existing allocations or overwrite patient bookings. Registration advances the existing numeric patient ID sequence.

The seed timetable uses fixed dates. For a repeatable demo after those dates, configure `SWAGAT_DEMO_CLOCK`; the patient UI uses the same reference time for upcoming/history presentation. Account/session expiry continues using actual database time. This is a synthetic rehearsal setting, not a clinical scheduling clock. For a new real date range, publish a reviewed canonical roster rather than changing identity/date columns through the allocation editor.

Existing doctor availability supports CSV download, validation and sync. A future external Excel connector must write through this same validated API; see [Slot integration plan](SLOT-INTEGRATION.md). No external sheet, OAuth account or synchronization worker is connected now.

## Calling

The account portal links to `/phone-call`, where callers can dial the configured `SWAGAT_RECEPTION_PHONE` (default `080 4027 0332`). Set `SWAGAT_PHONE_CALLS_ENABLED=false` to disable the dial action on a deployment. For browser voice setup, see [Browser voice deployment](BROWSER-VOICE-DEPLOYMENT.md).

To send Exotel handoffs to Reception, set a separate random `SWAGAT_EXOTEL_HANDOFF_TOKEN` of at least 32 characters in the Render account app and the Exotel agent’s private environment. Set `SWAGAT_EXOTEL_NURSE_ID` in Render to the enabled triage staff ID whose phone is the sole member of the Exotel Connect group. Run one Render instance. The nurse opens `/triage` and selects **Available for Exotel calls**. The tab renews availability every eight seconds, and availability expires after twenty seconds. Reception assigns the case from **Calls & handoffs**. The agent can verify acceptance for the matching call and case for up to sixty seconds after the first request while the nurse is available.

For the Exotel account demo, put these settings in the private Windows file `%TEMP%/swagat-exotel-demo/account.env`, one `NAME=value` per line. Use a fictional patient account and a dedicated test phone.

- `SWAGAT_BOOKING_ORIGIN` is the HTTPS portal origin without a path. Set `SWAGAT_BOOKING_PASSWORD` to the demo patient's password and `SWAGAT_DEMO_CALLER_MAP` to one `phone=patientId` pair.
- Set `EXOTEL_GREETING_ROUTE_TOKEN` to the existing private Voicebot route token. Set `OPENAI_API_KEY` and `SARVAM_API_KEY` for the voice services. Account mode defaults to `gpt-6-luna` and accepts `SWAGAT_OPENAI_MODEL` for a different Responses model.
- Set `SWAGAT_EXOTEL_HANDOFF_TOKEN` for nurse transfers. The launcher checks the portal and prepares the hold announcement on first use. An optional `hold-music.wav` alternates with it. Use mono 8 kHz, 16-bit PCM WAV files for `greeting.wav`, `rate-limit.wav` and hold audio.

From the repository root, run `.\apps\phone-agent\start-booking.ps1 -AccountBooking -LowLatency`. The default account port is 5002. LowLatency prepares the generic booking prompts in English, Hindi and Hinglish and shortens the initial playback buffer when audio arrives quickly. Keep the private environment, WAV files and logs outside Git.

The standalone Exotel entry point also accepts `SWAGAT_PHONE_HANDOFF_ORIGIN` and `SWAGAT_EXOTEL_HANDOFF_TOKEN` with `--handoff` for the mock booking demo. Verify the shared setup with a fictional call, including a missed transfer, before using it in the demo.

## Checks and local rehearsal

```sh
npm run build
npm run test:frontend
npm run test:frontend:browser
# Point this at a test database, not a live production branch:
npm run test:accounts
npm run test:accounts:browser
npm test
```

PostgreSQL tests use isolated temporary schemas selected through `TEST_DATABASE_URL`; some legacy migration tests also create and remove their own temporary test database. Use a dedicated Neon development branch or local PostgreSQL, not a branch serving actual patients.

For this workstation only, `npm run dev:accounts` starts local PostgreSQL and the application on port 4211. The initial setup code is in ignored `.local/first-supervisor-setup-code`. This helper uses the workstation's existing embedded PostgreSQL installation; deployment does not depend on it.

The account/API and browser flows were verified against local PostgreSQL. A real Neon connection and deployed HTTPS cookie/origin behavior must be smoke-tested with your supplied host settings. No external deployment or Neon database mutation was performed by this implementation.

The complete merged Node suite passed all 80 tests, including shared deployment account provisioning, restart persistence, conflict protection, bounded retention of expired authentication rate-limit buckets, server-side rejection of cross-doctor rescheduling, notification stream isolation and safe retry behavior for rejected versus uncertain Meta appointment and report sends. Account browser checks passed registration, invitations, booking, rescheduling, keeping the current slot, conflict and empty-slot feedback, reload persistence and logout/login at three widths. The credential-free deployment UI passed 60 viewport/theme combinations. A clean production-only installation was also checked without development dependencies or a sibling backend checkout.
