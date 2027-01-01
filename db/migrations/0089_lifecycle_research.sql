CREATE TABLE IF NOT EXISTS keel_lifecycle_research (
 mint text NOT NULL, model text NOT NULL, observed_at timestamptz NOT NULL,
 evaluated_at timestamptz NOT NULL DEFAULT now(), mc float8 NOT NULL CHECK(mc>0),
 score integer NOT NULL CHECK(score BETWEEN 0 AND 100), facts jsonb NOT NULL,
 PRIMARY KEY(mint,model,observed_at)
);
CREATE INDEX IF NOT EXISTS keel_lifecycle_research_recent ON keel_lifecycle_research(evaluated_at DESC);
