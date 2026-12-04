-- Central routing is authoritative; Milvus aliases mirror it for management.
CREATE TABLE IF NOT EXISTS kh_vector_collection (
  name TEXT PRIMARY KEY CHECK (name ~ '^kb_vector_[a-f0-9]{32}$'),
  space_id VARCHAR(64) NOT NULL CHECK (space_id ~ '^[a-f0-9]{64}$'),
  dimensions INTEGER NOT NULL CHECK (dimensions BETWEEN 2 AND 32768),
  state TEXT NOT NULL CHECK (state IN ('building','active','retired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS kh_vector_one_build ON kh_vector_collection ((true)) WHERE state='building';
CREATE TABLE IF NOT EXISTS kh_vector_route (
  id INTEGER PRIMARY KEY CHECK (id=1),
  backend TEXT NOT NULL CHECK (backend IN ('elasticsearch','milvus')),
  collection_name TEXT NOT NULL REFERENCES kh_vector_collection(name),
  epoch BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS kh_vector_generation (
  generation UUID NOT NULL,
  collection_name TEXT NOT NULL REFERENCES kh_vector_collection(name),
  document_id UUID NOT NULL,
  version INTEGER NOT NULL CHECK (version>0),
  content_id UUID NOT NULL,
  space_id VARCHAR(64) NOT NULL,
  chunk_count INTEGER NOT NULL CHECK (chunk_count>=0),
  digest VARCHAR(64) NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (generation,collection_name)
);
