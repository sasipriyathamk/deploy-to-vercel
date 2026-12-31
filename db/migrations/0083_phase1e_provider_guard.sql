CREATE TABLE IF NOT EXISTS provider_daily_admissions (
 provider text NOT NULL, day_utc date NOT NULL, admitted integer NOT NULL CHECK(admitted>0),
 PRIMARY KEY(provider,day_utc)
);
