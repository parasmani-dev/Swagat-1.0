# SWAGAT demo on Render Free

> This document describes the credentialed notification/database service. For the credential-free frontend and disabled calling placeholders, use `docs/FRONTEND-DEPLOYMENT.md` and `render.frontend.yaml`. The integrated service now starts with `npm run start:integrated`; `npm start` starts only the frontend.

This setup uses one public web service and one private PostgreSQL database. The app starts both notification loops in Meta mode. Keep the existing ngrok callback active while checking the Render endpoint.

## Dashboard setup

1. Push the tested branch to the linked Git repository before configuring Render. In Render, choose **New → Postgres**, select **Free**, and choose **Singapore** or a region close to your team. Create the database. Once its status is **Available**, copy the **Internal Database URL**. Disable external database access in its networking settings.
2. Choose **New → Web Service** and connect the Git repository. Select the tested branch, leave **Root Directory** blank, choose **Node** and the **Free** instance, and use the same region as the database.
3. Set **Build Command** to `npm ci --omit=dev`, **Start Command** to `npm run start:integrated`, and **Health Check Path** to `/health`. Startup runs the idempotent schema migrations before accepting traffic. Render supplies `PORT`. The repository's `render.integrated.yaml` is the corresponding Blueprint for this older service; the default `render.yaml` now deploys the account-backed frontend and Neon stack.
4. In **Environment Variables**, enter the following values using the existing test configuration. Keep secrets in the dashboard.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Internal Database URL from step 1 |
| `SWAGAT_NOTIFICATION_MODE` | `meta` |
| `SWAGAT_SERVICE_TOKEN` | A unique random secret of at least 24 characters |
| `SWAGAT_DEMO_PASSWORD` | A different random secret of at least 24 characters. Portal sign-in username is `demo`. |
| `META_WHATSAPP_API_VERSION` | `v27.0` |
| `META_WHATSAPP_ACCESS_TOKEN` | Token for the existing test app with messaging access |
| `META_WHATSAPP_PHONE_NUMBER_ID` | Existing test phone number ID |
| `META_APP_SECRET` | Current app secret |
| `META_WEBHOOK_VERIFY_TOKEN` | Current verification token |

5. Confirm both resources show **Free** before deployment. Open the service's HTTPS URL. Check that `/health` returns 200, the portal prompts for the demo password, and private appointment pages still require patient verification after entering the portal. Keep the fixture OTP and synthetic patient data confined to this gated demo.
6. While Meta still points to ngrok, test the deployed `/webhooks/whatsapp` with the verification challenge and a signed synthetic POST. Verify that missing or invalid signatures return 401 and that a signed delivery status updates an isolated test event. Keep tokens, message IDs and payload contents out of screenshots, logs and shell history.
7. Change the Meta callback only after the deployed route passes those checks and the team approves the cutover. Continue with the same WABA, app, test number and recipients. Trigger a fresh test event and confirm its signed delivery callback at the Render hostname.

## Restart and sleep behavior

Both workers poll a bounded batch of currently eligible events in ledger sequence order. Pending events and dispatch claims live in PostgreSQL, so a service restart can resume work and honor existing claims. A Meta send with an uncertain outcome keeps its claim to prevent a duplicate. Reconcile that event before sending another notification.

The Free service pauses its workers when the instance spins down. An incoming request brings it back. Verify a full sleep/wake cycle during the account-side rehearsal, and keep ngrok available for the live demo. Use a fresh Free database for the 20-day window because the database expires after 30 days.
