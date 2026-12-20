CREATE TABLE IF NOT EXISTS swagat_diagnostic_orders (
  order_id text PRIMARY KEY,
  patient_id text NOT NULL REFERENCES swagat_patients(patient_id),
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS swagat_reports (
  order_id text PRIMARY KEY REFERENCES swagat_diagnostic_orders(order_id),
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS swagat_linked_bookings (
  order_id text PRIMARY KEY REFERENCES swagat_diagnostic_orders(order_id),
  scan_appointment_id text NOT NULL UNIQUE REFERENCES swagat_appointments(appointment_id),
  review_appointment_id text NOT NULL UNIQUE REFERENCES swagat_appointments(appointment_id)
);
CREATE TABLE IF NOT EXISTS swagat_hospital_requests (
  request_key text PRIMARY KEY,
  request_payload jsonb NOT NULL,
  outcome jsonb
);
