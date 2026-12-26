CREATE TABLE IF NOT EXISTS keel_agent (
 id int PRIMARY KEY CHECK(id=1), state jsonb NOT NULL DEFAULT '{}',
 owner uuid, lease_until timestamptz, last_start timestamptz
);
INSERT INTO keel_agent(id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS keel_cycles (
 id uuid PRIMARY KEY, ran_at timestamptz NOT NULL DEFAULT now(),
 mode text NOT NULL, issues jsonb NOT NULL, decisions jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS keel_cycles_recent ON keel_cycles(ran_at DESC);
