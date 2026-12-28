# Team frontend release

This checkout serves the patient, reception, and nurse workspaces from one Node application. The default `render.yaml` deploys the account-backed frontend. The older Meta notification service is defined separately in `render.integrated.yaml`; `render.frontend.yaml` is a read-only frontend preview without working accounts.

## Publish the code and give the team access

1. Push the reviewed branch and open or update its pull request on GitHub. Give teammates repository access while it is private. If the pull request must be viewable by anyone without a GitHub invitation, a repository owner must change the repository visibility to **Public** in GitHub settings. Review the full repository history before that change, since public visibility exposes past commits too. A deployed web URL can be shared with teammates while the source repository stays private.
2. Merge the reviewed pull request into the deployment branch and connect that branch to Render. Keep the deployment branch protected and require the repository checks before merging.
3. Create a dedicated Neon development or demo database. Do not use live patient records with the public demonstration credentials.

## Deploy the account-backed application

1. Create a Render Blueprint from the repository root `render.yaml`. Render uses `.node-version` for Node 24.22.3. Its build command checks the frontend and its health path is `/health`.
   If an existing Blueprint was using the older `render.yaml`, review its sync plan before applying it. Render leaves removed service definitions running as unmanaged resources; decide separately whether the older service should continue.
2. Supply `DATABASE_URL` for the Neon demo database and `APP_ORIGIN` as the exact HTTPS origin that users will visit, such as `https://your-service.onrender.com`. Do not add a path or trailing slash. Render prompts for these `sync: false` values when a Blueprint is first created; if the Blueprint already exists, set them in the service environment dashboard. Keep the database URL and the generated `SUPERVISOR_SETUP_CODE` private.
3. The Blueprint enables `SWAGAT_DEMO_ACCOUNTS=true`. It provisions the seven fictional [shared demo logins](DEMO-ACCOUNTS.md) on first startup. Share the deployed URL with teammates; patients sign in with a patient ID and password, and staff sign in with email and password. Everyone using a shared account sees that account's changes. Use **Log out** or **Use another account** to switch identities.
4. Visit `/health`, `/patient`, `/reception`, and `/nurse` on the HTTPS URL. Sign in from two separate browsers and confirm bookings and changes appear across them. Check the browser console for errors. If the service has no database connection, the frontend preview can load but account actions will be unavailable.

For individual real accounts, disable `SWAGAT_DEMO_ACCOUNTS`, create the first supervisor using the private setup code, and have that supervisor invite staff and issue patient access. The initial password for newly issued patient access is `123456`; patients must change it before private records open. See [Neon deployment](NEON-DEPLOYMENT.md) for the account and database details.

The phone number and browser calling controls are display-only in this release. Email verification, password recovery, live voice calling, and external messaging are not part of this deployment.
