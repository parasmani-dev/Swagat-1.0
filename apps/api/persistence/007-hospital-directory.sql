ALTER TABLE swagat_staff ADD COLUMN IF NOT EXISTS coverage_departments text[] NOT NULL DEFAULT '{}';
ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS department_id text;
CREATE TABLE IF NOT EXISTS swagat_patient_histories (
  patient_id text PRIMARY KEY REFERENCES swagat_patients(patient_id),
  department_id text NOT NULL,
  payload jsonb NOT NULL
);
