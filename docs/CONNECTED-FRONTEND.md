# Frontend connected to PR #9

> Current preview: port 4211 now runs the credential-free frontend deployment server. Calling stays inactive and private services show "not connected". The backend rehearsal and its credentials below describe an optional separate development mode, started only with `npm run dev:connected`. See `FRONTEND-DEPLOYMENT.md` for the current deployment path.

> Latest update: database-backed supervisor/patient registration, invitations and cookie sessions are now implemented. Port 4211 can run `npm run dev:accounts`; deployment with `DATABASE_URL` uses the bundled Care backend, not the sibling checkout. See `NEON-DEPLOYMENT.md`. The full 56-test Node suite, account browser flows and 60 frontend viewport/theme combinations pass. Older rehearsal notes below are retained for context, not current deployment credentials.

## Unified reference design

### Calling entry points (frontend only)

The main `/` page now opens the Swagat welcome page and prominently shows the confirmed reception number **080 4027 0332**, calling information, and a button to `/patient#browser-calling`. Phone actions are inactive placeholders with no `tel:` link. `/workspaces.html` remains an alias for the same welcome page. The original patient entry page is retained at `/index.html` and the current patient portal at `/patient`.

The patient portal includes an expandable browser-calling area and a sidebar entry. Its embedded preview reserves space for call status, conversation, microphone level and Start/End controls. Controls stay disabled and clearly say "Not connected yet". No microphone capture, WebSocket, voice provider, or phone call is started by loading or using this preview. `/calling-config` exposes only the public phone metadata and the fixed `frontend-preview` status; no credentials are required or returned. Set `SWAGAT_RECEPTION_PHONE` to change the public number later. Real browser-call integration remains a deployment task.

`node tests/calling-ui.cjs` checks the phone link, main-page placement, embedded preview and disabled controls at three widths in both themes, and asserts that the pages make no microphone, WebSocket or external requests.

The live workspaces now load the same `design-system.css` and `workspace-shell.js`, based on `FRONTEND_SPEC.md` and `FRONTEND_VISUAL_REFERENCE.html`. Shared tokens use the exact light canvas, black/white ink, yellow accent, borders and dark surfaces. Radio Canada Big, Source Serif 4 and Geist Mono are served locally. Controls are square, cards use 16px radii, badges are pills, and all three workspaces share navigation, a 64px header, search, workspace switching, a persisted 200–480px sidebar and persisted light/dark preference. Switching workspaces does not transfer role credentials.

Open http://127.0.0.1:4211/workspaces.html for the shared Swagat welcome and workspace chooser. It follows the reference hero typography, gradient, numbered workflow, geometric assets and yellow footer. Workspace login panels use the same centered auth treatment. Dark mode applies to the welcome page and all connected workspaces.

`node tests/unified-theme.cjs` checks all four surfaces in two themes at 1440, 834 and 390 pixels (24 combinations), exact surface colors, font loading, theme and sidebar persistence, mobile navigation and reception sign-out. The connected frontend regression still verifies live booking/cancellation and reception/nurse handoffs independently of these visual checks.

The running backend is exact PR head `6fe57948110714998e5df1f822cf2c4e7be5634f`, fetched to `origin/pr-9` and checked out separately at `../Swagat-1.0-pr9-local`. The current `feat/portal-whatsapp` checkout and its existing backend/Render/notification edits were preserved. No merge, deployment, handset call or external message was performed.

Start the local rehearsal with `npm run dev:connected`. It uses the existing embedded PostgreSQL installation under `tmp/whatsapp-pg/node_modules`, a loopback database on 55459, backend on 4210 and web on 4211. Data persists under ignored `.local/connected-postgres`; restarting does not clear it. This workstation setup depends on the sibling PR checkout and existing embedded PostgreSQL dependency. The database password is an intentionally local-only fixture credential, not a deployment secret.

| Workspace | URL | Local access |
| --- | --- | --- |
| Patient portal | http://127.0.0.1:4211/patient | Patient `200003`, verification code `123456` |
| Reception dashboard | http://127.0.0.1:4211/reception | Supervisor token `mock-supervisor` |
| Nurse workspace | http://127.0.0.1:4211/nurse | Nurse token `mock-triage` |

The Care profile contains 16 doctors and 3,162 roster slots. The rehearsal fixes the backend clock at 27 December 2026 to keep the supplied 28 December roster reproducible. Records are fictional. This runtime uses the backend's local verification-code provider, not an SMS provider. Patient PIN routing is implemented via backend capability detection, but no patient PIN was enrolled or verified during this rehearsal.

## Review findings and changes

- The old patient portal chose the first general-medicine doctor and did not connect to PR #9's patient capability/PIN routes. Reused the PR's patient and hospital frontend, added patient consultation booking, and wired capability and patient-specific API proxies.
- The previous visual refresh was a separate project with fictional frontend records. It is not used as live hospital data. The connected reception screen loads `/v1/staff/hospital`, availability, directory, allocation CSV and case records from PR #9.
- Patient, supervisor and nurse sessions stay separate. No browser receives an injected service token. The patient proxy excludes staff operations, and the backend checks bearer roles and case ownership independently.
- Fixed a nurse queue bug where acceptance/resolution refresh was skipped while the queue was busy. Moved reception sign-out outside the auth panel so it remains accessible after connecting.
- Kept legacy `/staff` and opt-in `/triage` routes compatible. New `/nurse` uses explicit nurse-token login without the legacy server-side mock-account gate.

## Verified locally

`node tests/connected-frontend.cjs` uses installed Edge and the sibling Negotiator checkout's Playwright package. The local runtime must be running first. It verifies patient sign-in, consultation booking, cancellation, reception case assignment, assigned-nurse acceptance and resolution, anonymous appointment denial, nurse denial from supervisor data, and all three workspaces at 1440, 834 and 390 pixels. Screenshots are saved to ignored `.local/patient.png`, `.local/reception.png`, and `.local/nurse.png`.

PR #9: 23 selected backend/proxy/webhook regressions passed. Two additional PostgreSQL tests passed: roster sync/concurrency/restart persistence, and linked scan scheduling that preserves the existing consultation. These use isolated temporary database schemas rather than replacing the rehearsal data.

Current-worktree regression testing exposed an existing notification mismatch: `mock notification routing suppresses obsolete confirmations and replays of delivered cancellations` calls a pending-events workflow unavailable in mock mode (`POSTGRES_REQUIRED`). Those notification changes predated this frontend task and were preserved. The Render-runtime test requires additional configuration and is skipped by default. Neither result is claimed as a passing production notification integration.

## Remaining integration boundaries

No live voice audio, complete call transcripts, Exotel connectivity or WhatsApp delivery was verified. The reception queue shows recorded backend cases, not fabricated calls or inferred telephone connections. One clearly labelled local rehearsal case is created at startup. Browser regression cases are also labelled and persist locally. Production staff login, identity management and private credentials remain separate from these fictional local tokens.
