-- Global admission budget for interactive paid-provider requests, shared by all three routes.
-- A reservation counts even when work fails, times out, or is killed.
CREATE TABLE IF NOT EXISTS public.manual_provider_admissions (
  scope text PRIMARY KEY CHECK (scope = 'interactive-paid'),
  short_started_at timestamptz NOT NULL,
  short_used integer NOT NULL CHECK (short_used BETWEEN 1 AND 3),
  day_started_at timestamptz NOT NULL,
  day_used integer NOT NULL CHECK (day_used BETWEEN 1 AND 20)
);
