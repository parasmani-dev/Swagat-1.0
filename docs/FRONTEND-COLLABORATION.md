# Frontend collaboration draft

Branch: `codex/frontend-design-collaboration`

This is a draft for team review. Push follow-up commits to this branch to update the same PR. Anyone editing it needs write access to the repository. Keep the PR in draft until the team finishes reviewing it.

## Get the branch

```sh
git fetch origin
git switch --track origin/codex/frontend-design-collaboration
npm ci
npm run build
npm start
```

Without database configuration, open `http://localhost:4173` to review the frontend. Account-backed workflows require a local PostgreSQL database: follow the account setup in the main README and configure `DATABASE_URL`, `APP_ORIGIN`, and the first-supervisor setup code. Never commit `.env` files, database dumps, credentials, or `.local` preview files.

## What to edit

- `apps/web/public/welcome.css`, `welcome.js`, `workspaces.html`: landing page.
- `apps/web/public/workspace-theme.css`: shared workspace appearance, responsive styles, forms, and disclosures.
- `apps/web/public/workspace-experience.js`: compact summaries derived from loaded records and quick-action composition.
- `patient-booking.js`, `portal-records.js`: booking steps and searchable hospital directory.
- `hospital.js`, `nurse-queue.js`: staff views, queue details, and completed-request archive.
- `account-auth.js`, `apps/web/application-server.mjs`: role switching and sign-in. Choosing a different role signs out the current session before displaying the selected role's credential form; choosing the same role preserves its session.

The draft is based on current main and retains its browser voice, Exotel routing, nurse phone availability, and reservation functionality. Local frontend-only previews show calling as unavailable when its services are not configured.

## Review and validation

Check the patient, reception, and nurse views at desktop and mobile sizes. Verify booking, rescheduling, directory search and filters, expandable schedules, assignment/acceptance, and every cross-role switch from the homepage. Summary values must come from the loaded data; do not replace them with sample totals.

```sh
npm run build
npm run test:frontend
npm run test:frontend:browser
```

With `TEST_DATABASE_URL` pointing to a local test PostgreSQL database:

```sh
npm test
npm run test:accounts:browser
npm run test:demo:browser
```

Tests create isolated test schemas. The preview data and server processes from the author's computer are not part of this branch. Background texture sources are recorded in `apps/web/public/landing/campusos/README.md`.
