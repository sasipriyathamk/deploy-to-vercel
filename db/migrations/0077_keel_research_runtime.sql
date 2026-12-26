-- Apply after 0076. Single Research writer, independently paused on installation.
CREATE TABLE IF NOT EXISTS public.keel_research_control (
 id integer PRIMARY KEY CHECK (id=1), paused boolean NOT NULL DEFAULT true,
 owner uuid, lease_until timestamptz, last_cycle uuid,
 last_run timestamptz, last_error text
);
INSERT INTO public.keel_research_control(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS public.keel_research_daily (
 day date PRIMARY KEY, estimated_bytes bigint NOT NULL DEFAULT 0,
 write_bytes bigint NOT NULL DEFAULT 0, rows_written integer NOT NULL DEFAULT 0,
 http_200 integer NOT NULL DEFAULT 0, http_429 integer NOT NULL DEFAULT 0,
 synthetic integer NOT NULL DEFAULT 0, budget_paused boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS public.keel_research_delayed (
 mint text NOT NULL, lock_id bigint NOT NULL, portfolio text NOT NULL,
 rejected_at timestamptz NOT NULL, reason text NOT NULL, pool text, anchor float8,
 next_due timestamptz, outcomes jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY (mint,lock_id,portfolio),
 FOREIGN KEY (mint,lock_id,portfolio) REFERENCES public.keel_research_episodes(mint,lock_id,portfolio)
);
CREATE INDEX IF NOT EXISTS keel_research_delayed_due ON public.keel_research_delayed(next_due)
 WHERE next_due IS NOT NULL;
CREATE INDEX IF NOT EXISTS keel_research_waiting ON public.keel_research_episodes(locked_at)
 WHERE status='Wait';
