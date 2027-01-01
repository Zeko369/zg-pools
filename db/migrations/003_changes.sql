-- One row per check whose published schedule differs from the previous one.
-- Hashes join to pool_source_versions; equal hashes mean the same text was reinterpreted.
CREATE TABLE pool_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pool_id text NOT NULL REFERENCES pool_state(pool_id),
  previous_source_hash text NOT NULL,
  source_hash text NOT NULL,
  changes jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pool_changes_history ON pool_changes (pool_id, observed_at DESC);
