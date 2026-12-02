-- Optional M1 shadow ledger. Explicit opt-in; not needed by the production API.
CREATE TABLE IF NOT EXISTS kh_vector_shadow (
  run_id UUID NOT NULL,
  document_id UUID NOT NULL,
  collection_name TEXT NOT NULL,
  space_id VARCHAR(64) NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  content_id UUID NOT NULL,
  generation UUID NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('writing','ready','stale','failed','cleanup_failed')),
  chunk_count INTEGER NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  digest VARCHAR(64),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id,document_id)
);
