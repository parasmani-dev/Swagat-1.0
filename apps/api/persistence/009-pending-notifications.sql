CREATE INDEX IF NOT EXISTS swagat_notification_event_type_sequence
  ON swagat_events ((payload->>'type'), sequence);

CREATE INDEX IF NOT EXISTS swagat_appointment_event_history
  ON swagat_events ((payload->>'appointmentId'), sequence)
  WHERE payload->>'type' IN ('appointment.confirmed','appointment.rescheduled','appointment.cancelled');
