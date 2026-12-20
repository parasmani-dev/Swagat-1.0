DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'swagat_appointments'::regclass AND conname = 'swagat_appointments_slot_id_key') THEN
    ALTER TABLE swagat_appointments DROP CONSTRAINT swagat_appointments_slot_id_key;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'swagat_appointments'::regclass AND conname = 'swagat_appointments_status_check' AND pg_get_constraintdef(oid) NOT LIKE '%CANCELLED%') THEN
    ALTER TABLE swagat_appointments DROP CONSTRAINT swagat_appointments_status_check;
    ALTER TABLE swagat_appointments ADD CONSTRAINT swagat_appointments_status_check CHECK (status IN ('CONFIRMED', 'PENDING', 'CANCELLED'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS swagat_appointments_slot_id_key ON swagat_appointments (slot_id) WHERE status IN ('CONFIRMED', 'PENDING');
CREATE TABLE IF NOT EXISTS swagat_appointment_cancellations (
  appointment_id text PRIMARY KEY REFERENCES swagat_appointments(appointment_id),
  cancelled_at timestamptz NOT NULL DEFAULT now(),
  reason text
);
CREATE TABLE IF NOT EXISTS swagat_diagnostic_cancellation_followups (
  order_id text PRIMARY KEY REFERENCES swagat_diagnostic_orders(order_id),
  case_id text NOT NULL UNIQUE REFERENCES swagat_escalations(case_id),
  active boolean NOT NULL DEFAULT true
);
