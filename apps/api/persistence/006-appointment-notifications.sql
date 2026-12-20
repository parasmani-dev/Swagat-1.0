CREATE TABLE IF NOT EXISTS swagat_appointment_notification_claims (
  event_id text PRIMARY KEY REFERENCES swagat_events(event_id),
  claim_until timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS swagat_appointment_event_history ON swagat_events ((payload->>'appointmentId'), sequence)
  WHERE payload->>'type' IN ('appointment.confirmed', 'appointment.rescheduled', 'appointment.cancelled');
