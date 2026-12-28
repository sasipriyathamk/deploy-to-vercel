-- Read-only cadence simulation. Fold one mature day onto 720 steady-state ticks.
-- Unknown arrivals assume immediate visibility. Allow 3s for response and persistence.
with cohort as materialized (
select t.mint,t.status,t.first_seen_at, r.ingested_at from tokens t left join raw_events r on r.signature=t.sniper_buy_tx and r.mint=t.mint where first_seen_at>='2026-12-26 09:14:17Z' and first_seen_at<'2026-12-27 09:14:17Z'
), slots as (
select *,first_seen_at+h*interval '1 min' target from cohort cross join (values(0),(15),(60),(360),(1440)) z(h)
), ticks as (
select *,date_bin(interval '120 seconds',greatest(target,ingested_at)-interval '0.000001 seconds',timestamptz '2000-01-01 UTC')+interval '120 seconds' tick from slots
), sim as (
select *,tick+interval '3 seconds'<=target+case when h=0 then interval '5 min' else interval '2 min' end ok from ticks
), counts as (
select mint,status,bool_or(ok and h=0) anchor,bool_or(ok and h=60) hour_ok from sim group by mint,status
), batches as (select mod(extract(epoch from tick)::bigint,86400), count(*) n from sim where tick<=target+case when h=0 then interval '5 min' else interval '2 min' end group by 1)
select (select count(*) from sim where h=0 and ok) anchors,count(*) n,count(*) filter(where status='seen') seen,count(*) filter(where status='seen' and anchor and hour_ok) potential_pairs,(select count(*) from sim where ok) observable,(select sum(least(2,ceil(n/30.0))) from batches) calls,(select max(n) from batches) busiest from counts;
