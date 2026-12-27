CREATE TABLE IF NOT EXISTS swagat_voice_pins (
  patient_id text PRIMARY KEY REFERENCES swagat_patients(patient_id),
  salt text NOT NULL,
  verifier text NOT NULL,
  failures integer NOT NULL DEFAULT 0,
  locked_until timestamptz
);
CREATE TABLE IF NOT EXISTS swagat_voice_calls (
  call_id text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  patient_id text REFERENCES swagat_patients(patient_id),
  token_hash text UNIQUE
);
