-- Optional FOMO API admission; no token, wallet, lock or confidence mutation.
CREATE TABLE IF NOT EXISTS fomo_daily_admissions (
 kind text NOT NULL CHECK(kind IN ('fomo','fomo_privy')),
 day_utc date NOT NULL, admitted integer NOT NULL CHECK(admitted>0),
 PRIMARY KEY(kind,day_utc)
);
