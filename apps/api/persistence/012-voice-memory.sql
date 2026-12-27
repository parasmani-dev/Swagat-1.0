-- One bounded, structured checkpoint per patient. No transcripts or credentials.
CREATE TABLE IF NOT EXISTS swagat_voice_memory (
  patient_id text PRIMARY KEY REFERENCES swagat_patients(patient_id) ON DELETE CASCADE,
  summary jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS swagat_voice_memory_expiry ON swagat_voice_memory(expires_at);
