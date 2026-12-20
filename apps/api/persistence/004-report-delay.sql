ALTER TABLE swagat_patients ADD COLUMN IF NOT EXISTS sms_opt_in boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS swagat_review_approvals (
  approval_id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES swagat_diagnostic_orders(order_id),
  review_slot_id text NOT NULL REFERENCES swagat_slots(slot_id),
  ready_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('AWAITING_PATIENT', 'APPROVED', 'SUPERSEDED', 'NO_LONGER_REQUIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_slot_id text REFERENCES swagat_slots(slot_id),
  approved_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS swagat_one_pending_review_approval ON swagat_review_approvals (order_id) WHERE status = 'AWAITING_PATIENT';
CREATE INDEX IF NOT EXISTS swagat_review_approval_order ON swagat_review_approvals (order_id, created_at DESC);
CREATE TABLE IF NOT EXISTS swagat_report_delay_notifications (
  event_id text PRIMARY KEY REFERENCES swagat_events(event_id),
  order_id text NOT NULL REFERENCES swagat_diagnostic_orders(order_id),
  approval_id text REFERENCES swagat_review_approvals(approval_id),
  review_slot_id text NOT NULL REFERENCES swagat_slots(slot_id),
  ready_at timestamptz NOT NULL,
  callback_case_id text UNIQUE REFERENCES swagat_escalations(case_id)
);
CREATE INDEX IF NOT EXISTS swagat_delay_order ON swagat_report_delay_notifications (order_id);
ALTER TABLE swagat_report_delay_notifications ADD COLUMN IF NOT EXISTS claim_until timestamptz;
