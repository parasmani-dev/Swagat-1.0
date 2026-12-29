CREATE TABLE IF NOT EXISTS swagat_google_schedule_baselines (
    source_id text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 1,
    sheet_rows jsonb NOT NULL
);
