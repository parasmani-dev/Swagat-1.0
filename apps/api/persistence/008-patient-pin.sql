CREATE TABLE IF NOT EXISTS swagat_patient_pins (
  patient_id text PRIMARY KEY REFERENCES swagat_patients(patient_id),
  enrollment_mobile text,
  enrollment_until timestamptz,
  salt bytea,
  pin_hash bytea,
  failed_attempts integer NOT NULL DEFAULT 0,
  attempt_until timestamptz,
  CHECK ((pin_hash IS NULL AND salt IS NULL AND enrollment_mobile IS NOT NULL AND enrollment_until IS NOT NULL)
      OR (pin_hash IS NOT NULL AND salt IS NOT NULL AND enrollment_mobile IS NULL AND enrollment_until IS NULL))
);
