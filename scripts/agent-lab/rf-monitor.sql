-- Signal-selected cohort only. Null outcomes stay outside Brier and hit rates.
with recent as materialized (
 select mint,lock_id,evidence->>'provenance' src,evidence->'forecast' f
 from keel_runner_shadow where signal_at between now()-interval '7 days' and now()
 order by signal_at desc limit 300
), anchored as (
 select *,to_timestamp((f->>'at')::float8/1000) t,(f->>'mc')::float8 mc
 from recent where f->>'status'='ok' and f->>'version'='rf-shadow-1'
), paths as (
 select a.*,p.* from anchored a left join lateral (
 select coalesce((array_agg(r>=2 order by o) filter(where r>=2 or r<=.5))[1],false)::int win,
 (min(r)<=.3)::int crash,max(r) peak,
 extract(epoch from (min(o) filter(where r>=2)-a.t))/60 target_minutes,
 extract(epoch from ((array_agg(o order by r desc,o))[1]-a.t))/60 peak_minutes
 from (select observed_at o,d.mc/a.mc r, observed_at-lag(observed_at,1,a.t) over(order by observed_at) gap
 from diamond_market_samples d where d.mint=a.mint and d.observed_at>a.t and d.observed_at<=a.t+interval '6 hours') z
 having max(gap)<=interval '15 minutes' and max(o)>=a.t+interval '345 minutes'
 ) p on true where a.t<=now()-interval '6 hours' and a.mc>0
)
select src,f->>'window' cohort,count(*) mature,count(win) measured,count(distinct mint) filter(where win is not null) mints,
 avg(win) double_first,avg(crash) crash_rate,
 avg(power((f->>'first')::float8-win,2)) upside_brier,avg(power((f->>'crash')::float8-crash,2)) risk_brier,
 avg(peak_minutes) mean_time_to_peak,avg(target_minutes) mean_minutes_to_double
 from paths group by 1,2;