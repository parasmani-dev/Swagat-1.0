CREATE TABLE IF NOT EXISTS swagat_accounts (
 account_id text PRIMARY KEY,
 email text NOT NULL UNIQUE CHECK(email=lower(email)),
 name text NOT NULL,
 password_hash text NOT NULL,
 role text NOT NULL CHECK(role IN ('patient','supervisor','triage')),
 patient_id text UNIQUE REFERENCES swagat_patients(patient_id),
 staff_id text UNIQUE REFERENCES swagat_staff(staff_id),
 enabled boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((role='patient' AND patient_id IS NOT NULL AND staff_id IS NULL) OR (role<>'patient' AND patient_id IS NULL AND staff_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS swagat_account_sessions (
 token_hash text PRIMARY KEY,
 account_id text NOT NULL REFERENCES swagat_accounts(account_id) ON DELETE CASCADE,
 csrf_token text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS swagat_account_sessions_expiry ON swagat_account_sessions(expires_at);
CREATE TABLE IF NOT EXISTS swagat_account_invites (
 token_hash text PRIMARY KEY,
 email text NOT NULL,
 role text NOT NULL CHECK(role IN ('patient','supervisor','triage')),
 patient_id text REFERENCES swagat_patients(patient_id),
 staff_id text REFERENCES swagat_staff(staff_id),
 created_by text NOT NULL REFERENCES swagat_accounts(account_id),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 consumed_at timestamptz
);
CREATE TABLE IF NOT EXISTS swagat_auth_limits (
 limit_key text NOT NULL,
 window_start bigint NOT NULL,
 attempts integer NOT NULL DEFAULT 1,
 PRIMARY KEY(limit_key,window_start)
);
CREATE TABLE IF NOT EXISTS swagat_account_audit (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 account_id text REFERENCES swagat_accounts(account_id),
 event text NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS swagat_auth_limits_expiry ON swagat_auth_limits(window_start);
ALTER TABLE swagat_accounts ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE swagat_accounts ALTER COLUMN email DROP NOT NULL;
ALTER TABLE swagat_accounts ADD COLUMN IF NOT EXISTS password_change_required boolean NOT NULL DEFAULT false;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='swagat_staff_email_required' AND conrelid='swagat_accounts'::regclass) THEN
  ALTER TABLE swagat_accounts ADD CONSTRAINT swagat_staff_email_required CHECK (role='patient' OR email IS NOT NULL);
 END IF;
END $$;
