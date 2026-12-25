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
CREATE TABLE IF NOT EXISTS swagat_sessions (
  token_hash text PRIMARY KEY,
  patient_id text NOT NULL REFERENCES swagat_patients(patient_id),
  expires_at timestamptz NOT NULL
);
