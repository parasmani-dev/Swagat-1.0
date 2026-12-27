ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS browser_started_at timestamptz;
ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS browser_ended_at timestamptz;
ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS requested_at timestamptz;
ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS accepted_at timestamptz;
ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
