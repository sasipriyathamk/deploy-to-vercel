-- Manual review notes on a tracked wallet or a token, written by the user. Display only: nothing in scoring, Keel Intel,
-- Keelo or wallet polling reads these tables. Screenshots are stored in Postgres (bytea, capped at 4 MB each by the API).
CREATE TABLE IF NOT EXISTS keel_notes (
  id bigserial PRIMARY KEY,
  target_type text NOT NULL,
  target_id text NOT NULL,
  body text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  tag text,
  topic text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT keel_notes_type_chk CHECK (target_type IN ('wallet', 'token'))
);
CREATE INDEX IF NOT EXISTS keel_notes_target_idx ON keel_notes (target_type, target_id, created_at DESC);
CREATE TABLE IF NOT EXISTS keel_note_files (
  id bigserial PRIMARY KEY,
  note_id bigint NOT NULL REFERENCES keel_notes(id) ON DELETE CASCADE,
  mime text NOT NULL,
  bytes integer NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS keel_note_files_note_idx ON keel_note_files (note_id)
