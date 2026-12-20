CREATE TABLE IF NOT EXISTS swagat_staff (
  staff_id text PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('reception', 'supervisor', 'triage', 'admin')),
  token_hash text NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS swagat_escalations (
  case_id text PRIMARY KEY,
  summary text NOT NULL,
  priority text NOT NULL CHECK (priority IN ('ROUTINE', 'SENSITIVE', 'EMERGENCY')),
  call_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('OPEN', 'ASSIGNED', 'ACCEPTED', 'RESOLVED')),
  assignee_id text REFERENCES swagat_staff(staff_id),
  CHECK ((status = 'OPEN') = (assignee_id IS NULL))
);
CREATE TABLE IF NOT EXISTS swagat_verification_challenges (
  challenge_id text PRIMARY KEY,
  patient_id text NOT NULL,
  provider_reference text,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS swagat_challenges_patient_time ON swagat_verification_challenges (patient_id, created_at);
CREATE TABLE IF NOT EXISTS swagat_sessions (
  token_hash text PRIMARY KEY,
  patient_id text NOT NULL REFERENCES swagat_patients(patient_id),
  expires_at timestamptz NOT NULL
);
