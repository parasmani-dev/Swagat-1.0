CREATE TABLE IF NOT EXISTS swagat_pin_enrollment_audit (
  verification_id uuid PRIMARY KEY,
  patient_id text REFERENCES swagat_patients(patient_id),
  reception_actor text NOT NULL,
  identity_check text NOT NULL CHECK (identity_check = 'IN_PERSON_PHOTO_ID'),
  verified boolean NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  action text CHECK (action IN ('ENROLLED', 'RESET'))
);
CREATE INDEX IF NOT EXISTS swagat_pin_enrollment_failures
  ON swagat_pin_enrollment_audit (reception_actor, checked_at) WHERE NOT verified;
