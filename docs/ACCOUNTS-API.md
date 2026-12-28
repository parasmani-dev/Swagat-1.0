# Account API

These are same-origin web-application endpoints, separate from the versioned hospital API. They are available when `DATABASE_URL` and `APP_ORIGIN` configure the account-backed runtime.

All mutations require `Content-Type: application/json` and an `Origin` matching `APP_ORIGIN`. Login/registration return `{user,csrfToken}` and set an HttpOnly session cookie; they never return the session bearer token. Send `X-CSRF-Token` from the response on authenticated mutations. Credentials are not accepted through query parameters.

| Endpoint | Body / behavior |
| --- | --- |
| `GET /auth/config` | Account mode, minimum password length and whether first-supervisor setup is available. |
| `GET /auth/me` | Current user and CSRF token; 401 if not signed in. |
| `POST /auth/login` | Patients: `patientId`, `password`, `role: "patient"`. Staff: `email`, `password`, and their role. |
| `POST /auth/patient/register` | `name`, `mobile`, `dateOfBirth`, optional `gender`. Creates a new numeric patient ID with initial password `123456`; the patient must change it before opening private records. A previously issued valid patient invitation can still link an existing record. |
| `POST /auth/supervisor/register` | `name`, `email`, `password`, and the initial `setupCode` or a valid `invitation`. |
| `POST /auth/triage/register` | `name`, `email`, `password`, `invitation` for a dataset nurse. |
| `POST /auth/invitations` | Supervisor only: staff `email` and `role`, plus `staffId` for a nurse. Returns a one-time invitation token. |
| `POST /auth/patients/issue` | Supervisor only: `patientId`. Creates access for an existing patient and returns the ID and initial password `123456`. |
| `POST /auth/password` | Signed-in patient: `currentPassword`, `newPassword` (12–128 characters). Clears the first-login password-change requirement and revokes other sessions. |
| `POST /auth/logout` | `{}`; revokes current session and clears cookie. |

Errors use `{code,message}` with 400/401/403/409/413/415/429 as appropriate. The application uses generic login failures, server-side role/ownership checks and database-backed limits. Protected `/v1` and `/patient-api` requests use the session cookie; a client-supplied bearer header cannot impersonate another account. Legacy fixture verification and patient registration endpoints are blocked at the deployed gateway.

Accounts reference `swagat_patients` or `swagat_staff`. Tables are created by migration 016. Audit records exclude passwords, tokens and dates of birth. Patient sign-in does not use email. Staff email ownership must be confirmed by an independent delivery or reception process when needed; no email provider or password-recovery service is activated by these endpoints.
