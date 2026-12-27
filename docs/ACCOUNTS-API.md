# Account API

These are same-origin web-application endpoints, separate from the versioned hospital API. They are available when `DATABASE_URL` and `APP_ORIGIN` configure the account-backed runtime.

All mutations require `Content-Type: application/json` and an `Origin` matching `APP_ORIGIN`. Login/registration return `{user,csrfToken}` and set an HttpOnly session cookie; they never return the session bearer token. Send `X-CSRF-Token` from the response on authenticated mutations. Credentials are not accepted through query parameters.

| Endpoint | Body / behavior |
| --- | --- |
| `GET /auth/config` | Account mode, minimum password length and whether first-supervisor setup is available. |
| `GET /auth/me` | Current user and CSRF token; 401 if not signed in. |
| `POST /auth/login` | `email`, `password`, `role` (`patient`, `supervisor`, `triage`). |
| `POST /auth/patient/register` | `name`, `email`, `password`, `mobile`, `dateOfBirth`, optional `gender`. A valid `invitation` links an existing patient instead of creating a new record. |
| `POST /auth/supervisor/register` | `name`, `email`, `password`, and the initial `setupCode` or a valid `invitation`. |
| `POST /auth/triage/register` | `name`, `email`, `password`, `invitation` for a dataset nurse. |
| `POST /auth/invitations` | Supervisor only: `email`, `role`, plus `patientId` or `staffId` where applicable. Returns a one-time invitation token. |
| `POST /auth/logout` | `{}`; revokes current session and clears cookie. |

Errors use `{code,message}` with 400/401/403/409/413/415/429 as appropriate. The application uses generic login failures, server-side role/ownership checks and database-backed limits. Protected `/v1` and `/patient-api` requests use the session cookie; a client-supplied bearer header cannot impersonate another account. Legacy fixture verification and patient registration endpoints are blocked at the deployed gateway.

Accounts reference `swagat_patients` or `swagat_staff`. Tables are created by migration 016. Audit records exclude passwords, tokens and dates of birth. Existing account email ownership must be confirmed by an independent delivery or reception process when needed; no email provider or password-recovery service is activated by these endpoints.
