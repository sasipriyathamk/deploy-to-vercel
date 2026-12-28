import { sql } from "drizzle-orm";
import type { AppDb } from "./db";
import { asRows } from "./db/rows";

// One 72-hour experiment. Require a current, independently reviewed Neon cost forecast.
export const DAY = 86_400_000;
const ROW_BYTES = 768;
export function pilotConfig(env: Record<string,string|undefined>, now: number) {
  if (env.KEEL_K3_ENABLED !== "1" || env.VERCEL_ENV !== "production") return null;
  const start = Date.parse(env.KEEL_K3_START_UTC ?? "");
  const review = Date.parse(env.KEEL_K3_BUDGET_AS_OF ?? "");
  const cost = Number(env.KEEL_K3_PROJECTED_MONTH_USD);
  if (!(start>0 && start%DAY===0 && now>=start && now<start+3*DAY &&
        review<=now && review>now-DAY && cost>0 && cost<=60)) return null;
  const rows = Math.min(8000,Number(env.KEEL_K3_MAX_ROWS ?? 8000),
    Math.floor(Math.min(7_000_000,Number(env.KEEL_K3_MAX_BYTES ?? 7_000_000))/ROW_BYTES));
  if (!Number.isSafeInteger(rows) || rows<1) return null;
  return {start:new Date(start).toISOString(),rows};
}

// Clock and capacity are read after the transaction lock. All candidate data stays in Postgres.
// The four-minute lookback overlaps the two-minute parse cadence. Never borrow a later quote.
export function checkpointSql(start:string, rows:number) {
  return sql`
    WITH clock AS MATERIALIZED (
      SELECT statement_timestamp() AS tick, ${start}::timestamptz AS opened,
        date_trunc('day',statement_timestamp(),'UTC') AS midnight
    ), quota AS MATERIALIZED (
      SELECT greatest(0,least(64, least(8000,${rows}::int) - (
        SELECT count(*) FROM public.k3_checkpoints WHERE recorded_at>=midnight
      ))) AS remaining
      FROM clock
      WHERE tick>=opened AND tick<opened+interval '72 hours'
        AND EXISTS (SELECT FROM public.keel_research_daily
          WHERE day=(midnight AT TIME ZONE 'UTC')::date AND NOT budget_paused
            AND estimated_bytes<=240000000)
    ), due AS MATERIALIZED (
      SELECT t.mint,t.first_seen_at,t.status,h.minutes,
        t.first_seen_at+h.minutes*interval '1 minute' AS target
      FROM clock CROSS JOIN (VALUES (0),(15),(60),(360),(1440)) h(minutes)
      CROSS JOIN LATERAL (
        SELECT mint,first_seen_at,status FROM public.tokens
        WHERE first_seen_at>=greatest(opened,tick-interval '6 minutes'-h.minutes*interval '1 minute')
          AND first_seen_at<=tick-interval '2 minutes'-h.minutes*interval '1 minute'
        ORDER BY first_seen_at,mint LIMIT 64
      ) t
      WHERE (SELECT remaining FROM quota)>0
        AND NOT EXISTS (SELECT FROM public.k3_checkpoints k
          WHERE k.mint=t.mint AND k.first_seen_at=t.first_seen_at AND k.horizon_min=h.minutes)
      ORDER BY target,t.mint,h.minutes LIMIT 128
    ), picked AS MATERIALIZED (
      SELECT d.*,q.*,c.locked_at<=q.stamp AS known_lock
      FROM due d
      LEFT JOIN public.conf80_locks c ON c.mint=d.mint
      LEFT JOIN public.k3_checkpoints anchor ON anchor.mint=d.mint
        AND anchor.first_seen_at=d.first_seen_at AND anchor.horizon_min=0
      JOIN LATERAL (
        SELECT * FROM (
          SELECT h.observed_at stamp,'gmgn.marketCap' origin,NULL::text pool,
            h.price_usd price,h.mcap_usd cap,h.liq_usd liq
          FROM public.token_score_history h
          WHERE h.mint=d.mint AND h.source='rank'
            AND h.observed_at BETWEEN d.target AND d.target+interval '2 minutes'
          UNION ALL
          SELECT r.fetched_at,r.parsed->>'cap_origin',nullif(r.parsed->>'pool_address',''),
            (r.parsed->>'price_usd')::float8,(r.parsed->>'mcap_usd')::float8,
            CASE WHEN jsonb_typeof(r.parsed->'liq_usd')='number' THEN (r.parsed->>'liq_usd')::float8 END
          FROM public.capture_snapshots s JOIN public.capture_sources r ON r.snapshot_id=s.id AND r.mint=s.mint
          WHERE s.mint=d.mint AND r.status='ok' AND s.completed_at<=statement_timestamp()
            AND r.fetched_at BETWEEN d.target AND d.target+interval '2 minutes'
            AND jsonb_typeof(r.parsed->'price_usd')='number' AND jsonb_typeof(r.parsed->'mcap_usd')='number'
          UNION ALL
          SELECT (j->>'observedAt')::timestamptz,j->>'capOrigin',nullif(j->>'poolAddress',''),
            (j->>'priceUsd')::float8,(j->>'mcapUsd')::float8,
            CASE WHEN jsonb_typeof(j->'liqUsd')='number' THEN (j->>'liqUsd')::float8 END
          FROM (
            SELECT coalesce(u.payload->'snap',u.payload) AS j FROM public.token_checks u
            WHERE u.mint=d.mint AND u.checked_at BETWEEN d.target AND d.target+interval '6 minutes'
            UNION ALL
            SELECT m.payload FROM public.market_cache m
            WHERE m.cache_key='dex:'||d.mint AND m.fetched_at BETWEEN d.target AND d.target+interval '6 minutes'
          ) snap
          WHERE jsonb_typeof(j->'priceUsd')='number' AND jsonb_typeof(j->'mcapUsd')='number'
            AND (NOT j ? 'priceObservedAt' OR j->>'priceObservedAt'=j->>'observedAt')
            AND j->>'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$'
        ) x
        WHERE stamp BETWEEN d.target AND d.target+interval '2 minutes'
          AND origin ~ '^(gmgn|dexscreener|geckoterminal|coingecko|jupiter|birdeye)[.](marketCap|fdv)$'
          AND price>0 AND price<'Infinity' AND cap>0 AND cap<'Infinity'
          AND (pool IS NULL OR octet_length(pool)<=44)
          AND (anchor.pool IS NULL OR pool=anchor.pool)
        ORDER BY stamp,pool NULLS LAST,origin,price,cap,liq LIMIT 1
      ) q ON true
    ), written AS (
      INSERT INTO public.k3_checkpoints(mint,first_seen_at,horizon_min,status_at_read,
        locked_by_observation,observed_at,pool,provider,cap_origin,price_usd,cap_usd,liq_usd)
      SELECT mint,first_seen_at,minutes,status,coalesce(known_lock,false),stamp,pool,
        split_part(origin,'.',1),split_part(origin,'.',2),price,cap,
        CASE WHEN liq>=0 AND liq<'Infinity' THEN liq END
      FROM picked ORDER BY target,mint,minutes LIMIT coalesce((SELECT remaining FROM quota),0)
      ON CONFLICT DO NOTHING RETURNING 1
    )
    SELECT (SELECT remaining FROM quota)::int capacity, (SELECT count(*) FROM due)::int due,
      (SELECT count(*) FROM picked)::int observed, count(*)::int inserted FROM written`;
}

export async function runK3(db:AppDb,env:Record<string,string|undefined>=process.env) {
  const cfg=pilotConfig(env,Date.now());
  if (!cfg) return;
  try {
    const result=await db.transaction(async tx=>{
      await tx.execute(sql`SET LOCAL statement_timeout='750ms'`);
      const lock=await tx.execute(sql`SELECT pg_try_advisory_xact_lock(34190,3) AS held`);
      if (asRows<{held:boolean}>(lock)[0]?.held!==true) return;
      return asRows(await tx.execute(checkpointSql(cfg.start,cfg.rows)))[0];
    });
    if (result) console.info("[K3]",result);
  } catch {
    console.warn("[K3] checkpoint skipped, verify proposal, budget and timeout");
  }
}
