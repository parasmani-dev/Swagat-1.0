# Shared hospital demonstration accounts

These are deliberately public credentials for the fictional Care dataset. You and your teammates can use the same deployed application URL from different browsers or computers. All seven passwords are **`123456`**.

| Workspace | Name | Email | Dataset link |
| --- | --- | --- | --- |
| `/reception` | Demo Supervisor | `supervisor@swagat.demo` | Demo supervisor |
| `/nurse` | Nisha Pillai | `nurse@swagat.demo` | `NUR001` |
| `/patient` | Neel Shah | `patient1@swagat.demo` | `200001` |
| `/patient` | Ira Patel | `patient2@swagat.demo` | `200002` |
| `/patient` | Aarav Sen | `patient3@swagat.demo` | `200003` |
| `/patient` | Tara Kapoor | `patient4@swagat.demo` | `200004` |
| `/patient` | Rehan Bose | `patient5@swagat.demo` | `200005` |

## Deploy with Neon and any Node host

Neon stores the accounts and hospital records; your web service runs the app. Use the same `DATABASE_URL` on every app instance that should share accounts and bookings.

Set these host environment variables:

```text
NODE_ENV=production
DATABASE_URL=<your Neon PostgreSQL connection string>
APP_ORIGIN=https://<your deployed application hostname>
SWAGAT_DEMO_ACCOUNTS=true
```

Run `npm ci --omit=dev && npm run build`, then `npm start`. The supplied `render.neon.yaml` already enables `SWAGAT_DEMO_ACCOUNTS` for this requested demonstration. Other Node hosts need the same variables and commands. Keep `APP_ORIGIN` specific to the hostname used in that service's browser; it is required for secure cookies and mutation checks. For a future separate frontend/API topology, use a same-origin proxy as this stack does.

Startup initializes missing hospital/account tables and provisions missing demo accounts before listening. No local database export or manual SQL is necessary for a new Neon demo branch. Existing matching local demo accounts can also be migrated and adopted. The passwords are hashed in the database; the public password shown here is never used as a session or provider credential.

Provisioning is atomic and safe across concurrent instances. Restarts do not reset passwords, account IDs, bookings, enabled status or assignments. Conflicting email/account links cause a clear startup error instead of being overwritten. The expected five fictional patient names/IDs and the enabled dataset nurse must exist. Share this document and your deployed URL with your teammate; no email delivery, phone, browser-call or Excel credentials are needed to sign in.

Your teammate can use a separate browser session with any listed account. Changes made with a shared login are visible to everyone using it. Patient accounts still see only their own records; the nurse still sees assigned cases. Each login creates its own session, so signing out in one browser does not sign everyone else out.

## Disable shared demonstration access

Use these accounts only with fictional demo data. Set `SWAGAT_DEMO_ACCOUNTS=false` and restart to block their login and existing sessions without deleting records. If no independent supervisor exists, supply `SUPERVISOR_SETUP_CODE` (at least 32 characters) and register one normally. Normal registration keeps the 12-character minimum even while the shared deployment demo is enabled. Only the seven documented demo emails accept the short demo password.

To rehearse the same shared mode locally, run `npm run dev:accounts -- --shared-demo-accounts`. The separate `--six-digit-demo-passwords` option remains a localhost-only development option. It is not required for deployed shared accounts. Phone `080 4027 0332`, browser calling, email verification and external Excel synchronization remain placeholders/deferred.
