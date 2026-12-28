ALTER TABLE swagat_escalations ADD COLUMN IF NOT EXISTS browser_cancelled_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'swagat_escalations'::regclass
      AND conname = 'swagat_escalations_assignment_check'
  ) THEN
    ALTER TABLE swagat_escalations DROP CONSTRAINT IF EXISTS swagat_escalations_check;
    ALTER TABLE swagat_escalations ADD CONSTRAINT swagat_escalations_assignment_check CHECK (
      (browser_cancelled_at IS NULL AND (status = 'OPEN') = (assignee_id IS NULL))
      OR (browser_cancelled_at IS NOT NULL AND browser_started_at IS NOT NULL
          AND status = 'RESOLVED' AND assignee_id IS NULL AND resolved_at IS NOT NULL)
    );
  END IF;
END $$;
