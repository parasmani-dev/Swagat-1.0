# Deploying the Swagat frontend

> For database-backed supervisor/patient registration and login, use `NEON-DEPLOYMENT.md` and the root `render.yaml`. `npm start` automatically selects that application when `DATABASE_URL` is set. This document covers the no-database frontend preview.

The frontend is ready to host without a database, service tokens, OpenAI, Sarvam, Exotel or WhatsApp credentials. Calling is intentionally unavailable. This guide does not deploy the application or enable clinical services.

## Start from a clean checkout

Use Node 24.22.3 or newer, matching `.node-version`.

```sh
npm ci --omit=dev
npm run build
npm start
```

The production server listens on `0.0.0.0` and uses the host-provided `PORT` (default 4173). It serves the checked-in HTML, browser JavaScript, styles, local fonts and reference images directly. No sibling checkout, embedded PostgreSQL, Python runtime, paid provider, or transpilation is used by this startup path. `npm run build` validates browser syntax, HTML metadata and local asset references.

`/health` returns HTTP 200 and frontend readiness. Backend configuration is reported separately and is not required for frontend health.

## Hosting configuration

- Build command: `npm ci --omit=dev && npm run build`
- Start command: `npm start`
- Health path: `/health`
- Environment: `NODE_ENV=production`
- Display phone: `SWAGAT_RECEPTION_PHONE=080 4027 0332` (also the default)

`render.frontend.yaml` is a separate frontend-only Blueprint. It provisions no database and requests no provider secrets. The default `render.yaml` is the account-backed service; the older credentialed notification service is in `render.integrated.yaml`. Select the frontend-only Blueprint only when you want a public preview without working accounts.

An optional container definition is provided as `Dockerfile.frontend`:

```sh
docker build -f Dockerfile.frontend -t swagat-frontend .
docker run --rm -p 8080:8080 swagat-frontend
```

The Node startup is verified locally. The Docker definition is supplied for hosts that use containers; container execution must be verified where Docker is available.

## Pages and placeholder behavior

| Page | Route |
| --- | --- |
| Main / workspace chooser | `/`, `/workspaces.html` |
| Patient portal | `/patient`, `/pin` |
| Reception dashboard | `/reception`, `/hospital` |
| Nurse workspace | `/nurse` |
| Browser caller preview | `/calling`, `/browser-call.html` |
| Legacy patient screen | `/index.html` |

Unknown routes return a branded HTTP 404. Legacy server-authenticated demo queues at `/staff` and `/triage` remain unavailable without explicit server-side configuration; use the canonical routes above.

All pages use the reference design and local fonts. Light/dark theme and sidebar settings persist in the browser. Patient, reception and nurse sessions remain separate.

The main page displays **080 4027 0332**, but phone actions have no `tel:` link and are marked unavailable. Browser call controls remain disabled. The frontend denies microphone/camera access with Permissions Policy and makes no voice/WebSocket connections. Supplying provider credentials alone does not activate calling: a future, explicit integration change is required.

Without an API origin, private service requests return a clear HTTP 503 and the UI labels itself a frontend preview. It does not fabricate patient, appointment or staff records. Preview sign-in actions are disabled. Health and public pages remain available.

## Connect the backend later

Set `SWAGAT_API_ORIGIN` to the separately deployed hospital API origin, for example `https://hospital-api.example` (no `/v1`, path, credentials or query). The server forwards only allowed API paths and the requesting user's bearer header. It injects no service credentials. Confirm the deployed backend provides PR #9-compatible Care, verification, appointment, supervisor and nurse operations before enabling real accounts. The older backend in this worktree is not silently deployed by `npm start`.

The existing notification/database runtime is preserved under `npm run start:integrated`. It still needs its own database, authentication and Meta configuration. This is not started by frontend deployment. `npm run dev:connected` remains a workstation-only rehearsal that depends on the separate PR #9 checkout and local PostgreSQL setup.

## Verification

```sh
npm run build
npm run test:frontend
```

For browser checks, install development dependencies and a Playwright browser, then run `npm run test:frontend:browser`. This suite starts the production frontend on an ephemeral port with no credentials, visits every public page and its local links, checks both themes at mobile/tablet/desktop widths, and asserts that phone and browser calling cannot activate. Existing workstation-only integration suites remain available for the PR #9 backend rehearsal.

Production staff identity/login, patient verification delivery, real voice calling and external notifications are integration work beyond this frontend preview. No deployment was performed as part of this preparation.

## Local preparation results

- Clean production-only `npm ci --omit=dev --ignore-scripts` and frontend build passed in an isolated directory with no `.env` file or sibling checkout.
- Five production-server tests passed, including placeholder enforcement, route/asset serving, explicit optional API forwarding, 404/path handling and credential-free startup.
- Browser audit passed for 10 pages across 60 light/dark and viewport combinations, with no broken assets, script errors, external requests, microphone requests or WebSockets.
- The Docker engine was unavailable locally, so the container build/run has not been verified. The Node production path was verified directly.
- The later account-backed stack also passed the full 56-test Node regression suite and account browser checks. See `NEON-DEPLOYMENT.md`. No live voice or messaging provider integration is certified by these tests.
