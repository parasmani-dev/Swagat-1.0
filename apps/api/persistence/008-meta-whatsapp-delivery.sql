CREATE TABLE IF NOT EXISTS swagat_meta_whatsapp_deliveries (
  message_id text PRIMARY KEY,
  event_id text UNIQUE REFERENCES swagat_events(event_id),
  status text NOT NULL CHECK (status IN ('SENT', 'FAILED', 'DELIVERED', 'READ'))
);
ALTER TABLE swagat_receipts DROP CONSTRAINT IF EXISTS swagat_receipts_status_check;
ALTER TABLE swagat_receipts ADD CONSTRAINT swagat_receipts_status_check
  CHECK (status IN ('SENT', 'DELIVERED', 'READ', 'FAILED'));
