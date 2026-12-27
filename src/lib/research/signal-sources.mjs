// Only the original decision clock is eligible. No lifecycle backfills or page forecasts.
export const contextSql = `
with checks as (
 select x.*,to_timestamp(x.ms/1000.0) cutoff,l.locked_at,l.entry_price_usd baseline,
 l.entry_liq_usd depth,l.entry_mcap_usd mc
 from jsonb_to_recordset($1::jsonb) x(mint text,id text,ms bigint,pair text)
 join conf80_locks l on l.mint=x.mint and (extract(epoch from l.locked_at)*1000000)::bigint=x.id::bigint
 where l.locked_at<=to_timestamp(x.ms/1000.0) limit 18
)
, shadow_rows as materialized (select c.*,s.completed_at,s.kind,s.status,s.signals,
 (select json_build_array(count(distinct thesis_id),count(distinct lower(nullif(evidence->>'handle',''))),
 max(received_at)) from keel_research_theses where mint=c.mint and received_at<=c.cutoff
 and published_at<=c.cutoff and received_at>c.cutoff-interval '15 minutes') discussion,
 (select json_build_array(completed_at,left(result->>'classification',40)) from keel_research_ai_runs
 where mint=c.mint and status='ok' and completed_at<=c.cutoff and evidence_as_of<=c.cutoff
 order by completed_at desc limit 1) ai,
 (select json_agg(json_build_array(observed_at,price_usd) order by observed_at)
 from (select observed_at,price_usd from token_score_history where mint=c.mint and source='rank'
 and observed_at between c.locked_at and c.cutoff order by observed_at desc limit 24) r) ranks,
 (select json_agg(json_build_array(observed_at,snapshot->'price',snapshot->'flow') order by observed_at)
 from keel_research_memory where mint=c.mint and lock_id=c.id::bigint and snapshot->>'pair'=c.pair
 and observed_at between c.locked_at and c.cutoff and snapshot->>'policy_version'=$2) history,
 (select json_build_array(count(*),avg(pnl),max(exit_at)) from (
 select distinct on (mint) pnl,exit_at from keel_research_episodes
 where source='tracked' and portfolio='A' and status='Closed' and mint<>c.mint
 and policy_version=$2 and not is_synthetic_quote and pnl is not null and entry_at<=exit_at
 and exit_at<c.cutoff and checked_at<c.cutoff and entry_mc between c.mc*0.75 and c.mc*1.25
 order by mint,exit_at,lock_id) e) prior
from checks c left join lateral (
 select completed_at,kind,status,(select json_object_agg(k,json_build_array(v->>'s',v->>'st',
 case when cs.fetched_at is null then null
      when k='website' then to_jsonb(length(trim(v->>'v'))>0) else v->'v' end,cs.fetched_at))
 from jsonb_each(snap.fields) t(k,v)
 left join capture_sources cs on cs.snapshot_id=snap.id and cs.source=(v->>'s') and cs.fetched_at<=c.cutoff
 where k in ('holder_count','top10_pct','bundler_pct','bot_degen_pct','website')) signals
 from capture_snapshots snap where mint=c.mint and completed_at between c.locked_at and c.cutoff
 order by completed_at desc,id desc limit 1
) s on true)
-- At most 18 rows inside the shadow response allowance.
select * from shadow_rows r where octet_length(row_to_json(r)::text)<=6000`;
