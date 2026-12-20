CREATE TABLE IF NOT EXISTS swagat_slots (
  slot_id text PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS swagat_appointments (
  appointment_id text PRIMARY KEY,
  patient_id text NOT NULL,
  slot_id text NOT NULL UNIQUE REFERENCES swagat_slots(slot_id),
  status text NOT NULL CHECK (status IN ('CONFIRMED', 'PENDING'))
);
CREATE TABLE IF NOT EXISTS swagat_booking_requests (
  scope text PRIMARY KEY,
  slot_id text NOT NULL,
  result jsonb
);
CREATE TABLE IF NOT EXISTS swagat_events (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id text NOT NULL UNIQUE,
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS swagat_receipts (
  event_id text PRIMARY KEY REFERENCES swagat_events(event_id),
  status text NOT NULL CHECK (status IN ('SENT', 'DELIVERED', 'FAILED'))
);
CREATE SEQUENCE IF NOT EXISTS swagat_patient_ids START WITH 100003;
CREATE TABLE IF NOT EXISTS swagat_patients (
  patient_id text PRIMARY KEY DEFAULT nextval('swagat_patient_ids')::text,
  name text NOT NULL,
  mobile text NOT NULL,
  date_of_birth date NOT NULL,
  gender text NOT NULL,
  whatsapp_opt_in boolean NOT NULL DEFAULT false,
  UNIQUE (mobile, date_of_birth)
);
