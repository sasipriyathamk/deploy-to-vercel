-- Read only. Bind the approved UTC start as $1. Fail closed until the full pilot ends.
WITH run AS (SELECT $1::timestamptz AS start_at, $1::timestamptz+interval '72 hours' AS stop_at),
slots AS (
 SELECT t.mint,t.first_seen_at,t.status,h.minutes,
    t.first_seen_at+h.minutes*interval '1 minute'
      +CASE WHEN h.minutes=0 THEN interval '5 minutes' ELSE interval '2 minutes' END AS deadline,
    stop_at
 FROM run JOIN public.tokens t ON t.first_seen_at>=start_at AND t.first_seen_at<stop_at
 CROSS JOIN (VALUES (0),(15),(60),(360),(1440)) h(minutes)
), evidence AS (
 SELECT s.*,k.mint IS NOT NULL AS observed,
   CASE WHEN s.minutes>0 AND nullif(btrim(a.pool),'') IS NOT NULL
        AND k.pool=a.pool AND k.cap_origin=a.cap_origin
     THEN k.price_usd/a.price_usd-1 END AS comparable_return
 FROM slots s LEFT JOIN public.k3_checkpoints k
   ON k.mint=s.mint AND k.first_seen_at=s.first_seen_at AND k.horizon_min=s.minutes
 LEFT JOIN public.k3_checkpoints a
   ON a.mint=s.mint AND a.first_seen_at=s.first_seen_at AND a.horizon_min=0
), totals AS (
 SELECT count(*) FILTER(WHERE deadline<stop_at) eligible,
   count(*) FILTER(WHERE deadline<stop_at AND observed) filled,
   count(*) FILTER(WHERE deadline>=stop_at) censored,
   count(*) FILTER(WHERE deadline<stop_at AND minutes=60 AND status='seen') seen,
   count(comparable_return) FILTER(WHERE deadline<stop_at AND minutes=60 AND status='seen') pairs
 FROM evidence
)
SELECT *, (now()>=(SELECT stop_at FROM run) AND eligible>0 AND seen>0
  AND filled*5>=eligible*3 AND pairs*2>=seen) AS coverage_pass
FROM totals;
