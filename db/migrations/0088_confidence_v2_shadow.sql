CREATE TABLE IF NOT EXISTS keel_confidence_v2 (
 mint text NOT NULL, bucket timestamptz NOT NULL, evaluated_at timestamptz NOT NULL,
 quote_at timestamptz NOT NULL, mc double precision NOT NULL CHECK(mc>0),
 liq double precision, v1 integer, score integer NOT NULL CHECK(score BETWEEN 0 AND 100),
 evidence integer NOT NULL CHECK(evidence BETWEEN 0 AND 100), label text NOT NULL,
 details jsonb NOT NULL, PRIMARY KEY(mint,bucket)
);
CREATE INDEX IF NOT EXISTS keel_confidence_v2_time ON keel_confidence_v2(evaluated_at DESC);
