-- Temporary enrollment authorization. The sole verifier is in 011.
CREATE TABLE IF NOT EXISTS swagat_pin_enrollment_grants (
  patient_id text PRIMARY KEY REFERENCES swagat_patients(patient_id),
  mobile text NOT NULL,
  expires_at timestamptz NOT NULL
);
