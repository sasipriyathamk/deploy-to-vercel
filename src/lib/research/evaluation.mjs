import { policy } from "../rules.mjs";

const books = ["A", "A0", "C", "I"];
// Group inside Postgres. No raw evidence, mint histories or unbounded rows
// are returned to the API. Rank AFTER splitting cohorts, including each regime.
const statsSql = `
with closed as (
 select portfolio,mint,lock_id,pnl,regime,data_degraded,is_synthetic_quote synthetic
 from public.keel_research_episodes
 where source='tracked' and status='Closed' and pnl is not null
), ranked as (
 select *, row_number() over(partition by portfolio,synthetic,segment
   order by pnl desc,mint,lock_id) as rank
 from closed cross join lateral (values ('all'),(regime)) s(segment)
 where segment is not null
)
select portfolio,synthetic,segment,excluded,
 count(distinct mint)::int n, count(*)::int trades,
 count(*) filter(where data_degraded)::int degraded,
 avg((pnl>0)::int)::float8 win_rate, avg(pnl) expectancy_usd,
 avg(pnl)*100/$1::float8 mean_return_pct,
 percentile_cont(0.5) within group(order by pnl)*100/$1::float8 median_return_pct
from ranked cross join (values (true),(false)) f(excluded)
where not excluded or rank<>1 or pnl<=0
group by portfolio,synthetic,segment,excluded`;

// Diagnostic flags may overlap. They identify evidence to investigate, not
// causal proof. An unavailable model is never counted as a deliberate veto.
const attributionSql = `
select e.portfolio,
 count(*) filter(where (e.status='Closed' and e.reason='Stop loss' and e.pnl<0)
   or (d.outcomes->'360'->>'return')::float8<=-0.5)::int intake_signal,
 count(*) filter(where e.status='Rejected' and
   (e.reason like 'Score % below entry' or e.reason in
   ('Below entry band','Above cap · log only','Thin liquidity','Outside 10m–24h window','Pool under 10m',
    'Unstable momentum','Unstable trend','Weak buy flow','Ownership risk or unknown',
    'Contract risk or unknown','Insider concentration','Insider supply unknown')))::int mechanical_filter,
 count(*) filter(where e.ai_verdict='VETO')::int ai_veto,
 count(*) filter(where e.entry_at is not null and (e.is_synthetic_quote or
   e.mark_evidence->>'execution_class'='Exit route disappeared'))::int execution,
 count(*) filter(where e.status='Closed' and e.pnl<0 and e.reason in ('Time limit','Trailing stop'))::int exit_timing,
 count(*) filter(where e.ai_status='unavailable')::int ai_unavailable,
 count(*) filter(where e.data_degraded)::int degraded_episodes,
 count(*) filter(where e.status='Open')::int open_positions
from public.keel_research_episodes e left join public.keel_research_delayed d using(mint,lock_id,portfolio)
where e.source='tracked' group by e.portfolio`;

export async function evaluateResearch(query) {
  const stats = await query(statsSql, [policy.size]);
  const attribution = await query(attributionSql);
  const portfolios = {};
  for (const portfolio of books) {
    function cohort(synthetic, segment = "all") {
      function metric(excluded) {
        const row = stats.find(
          (x) =>
            x.portfolio === portfolio &&
            x.synthetic === synthetic &&
            x.segment === segment &&
            x.excluded === excluded,
        );
        const {
          n = 0,
          trades = 0,
          degraded = 0,
          win_rate = null,
          expectancy_usd = null,
          mean_return_pct = null,
          median_return_pct = null,
        } = row ?? {};
        return {
          n,
          trades,
          degraded,
          win_rate,
          expectancy_usd,
          mean_return_pct,
          median_return_pct,
          preliminary: n < 50,
        };
      }
      return { overall: metric(false), excludingLargestWinner: metric(true) };
    }
    const verified = cohort(false);
    const { portfolio: ignored, ...failures } = attribution.find((x) => x.portfolio === portfolio) ?? {
      intake_signal: 0,
      mechanical_filter: 0,
      ai_veto: 0,
      execution: 0,
      exit_timing: 0,
      ai_unavailable: 0,
      degraded_episodes: 0,
      open_positions: 0,
    };
    portfolios[portfolio] = {
      n: verified.overall.n,
      preliminary: verified.overall.preliminary,
      verified,
      synthetic: cohort(true),
      diagnostics: failures,
      regimes: Object.fromEntries(
        ["Strong", "Normal", "Weak"].map((key) => [
          key,
          {
            verified: cohort(false, key),
            synthetic: cohort(true, key),
          },
        ]),
      ),
    };
  }
  return portfolios;
}
