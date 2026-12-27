-- Allocation state belongs to the existing canonical slot, not a second calendar.
ALTER TABLE swagat_slots ADD COLUMN IF NOT EXISTS allocation_status text NOT NULL DEFAULT 'available' CHECK (allocation_status IN ('available','booked','blocked'));
ALTER TABLE swagat_slots ADD COLUMN IF NOT EXISTS allocated_patient_id text REFERENCES swagat_patients(patient_id);
ALTER TABLE swagat_slots ADD COLUMN IF NOT EXISTS allocation_version bigint NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='swagat_slots'::regclass AND conname='swagat_allocation_patient_check') THEN
    ALTER TABLE swagat_slots ADD CONSTRAINT swagat_allocation_patient_check CHECK ((allocation_status='booked')=(allocated_patient_id IS NOT NULL));
  END IF;
END $$;
