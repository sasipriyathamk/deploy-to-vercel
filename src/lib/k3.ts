import {liveBatches,type Slot,type Quote} from "./k3-dex";
import { sql } from "drizzle-orm";
import type { AppDb } from "./db";
import { asRows } from "./db/rows";

// One 72-hour experiment. Require a current, independently reviewed Neon cost forecast.
export const DAY = 86_400_000;
const ROW_BYTES = 768;
export function pilotConfig(env: Record<string,string|undefined>, now: number) {
  if (env.KEEL_K3_ENABLED !== "1" || env.VERCEL_ENV !== "production") return null;
  const start = Date.parse(env.KEEL_K3_START_UTC ?? "");
  const review = Date.parse(env.KEEL_K3_ATTESTED_AT ?? env.KEEL_K3_BUDGET_AS_OF ?? "");
  const cost = Number(env.KEEL_K3_PROJECTED_MONTH_USD);
  const cap = Number(env.KEEL_K3_BUDGET_CAP_USD ?? 60);
  if (!(start>0 && start%DAY===0 && now>=start && now<start+3*DAY &&
        review<=now && review>now-3*DAY && Number.isFinite(cap) && cap>0 && cap<=150 &&
        cost>0 && cost<=cap)) return null;
  const rows = Math.min(8000,Number(env.KEEL_K3_MAX_ROWS ?? 8000),
    Math.floor(Math.min(7_000_000,Number(env.KEEL_K3_MAX_BYTES ?? 7_000_000))/ROW_BYTES));
  if (!Number.isSafeInteger(rows) || rows<1) return null;
  return {start:new Date(start).toISOString(),rows};
}

// Closed windows get four minutes of overlapping stored-only reconciliation.
function windows(start:string,rows:number,live:boolean){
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
        t.first_seen_at+h.minutes*interval '1 minute' AS target,
        t.first_seen_at+h.minutes*interval '1 minute'+w.span AS deadline
      FROM clock CROSS JOIN (VALUES (0),(15),(60),(360),(1440)) h(minutes)
      CROSS JOIN LATERAL (SELECT CASE WHEN h.minutes=0 THEN interval '5 minutes' ELSE interval '2 minutes' END span) w
      CROSS JOIN LATERAL (
        SELECT mint,first_seen_at,status FROM public.tokens
        WHERE first_seen_at>=greatest(opened,tick-w.span-CASE WHEN ${live} THEN interval '0' ELSE interval '4 minutes' END-h.minutes*interval '1 minute')
          AND first_seen_at<=tick-h.minutes*interval '1 minute'
          AND (${live} = (first_seen_at>=tick-w.span-h.minutes*interval '1 minute'))
        ORDER BY first_seen_at,mint LIMIT 64
      ) t
      WHERE (SELECT remaining FROM quota)>0
        AND NOT EXISTS (SELECT FROM public.k3_checkpoints k
          WHERE k.mint=t.mint AND k.first_seen_at=t.first_seen_at AND k.horizon_min=h.minutes)
      ORDER BY target,t.mint,h.minutes LIMIT 128
    )`;
}

export function claimSql(start:string,rows:number){
  return sql`${windows(start,rows,true)}, batch AS MATERIALIZED (
    SELECT d.mint,d.minutes,d.deadline,a.pool FROM due d
    LEFT JOIN k3_checkpoints a ON a.mint=d.mint AND a.first_seen_at=d.first_seen_at AND a.horizon_min=0
    ORDER BY d.deadline,d.mint LIMIT least(60,coalesce((SELECT remaining FROM quota),0))
  ), claim AS (
    INSERT INTO public.k3_dex_ticks(tick,kind,until_at)
    SELECT date_bin(interval '2 minutes',tick,timestamptz '2000-01-01 UTC'),'claim',tick+interval '10 seconds'
    FROM clock WHERE EXISTS(SELECT FROM batch)
      AND NOT EXISTS(SELECT FROM public.k3_dex_ticks b WHERE b.until_at>clock.tick)
    ON CONFLICT DO NOTHING RETURNING tick
  ) SELECT batch.*,claim.tick FROM batch CROSS JOIN claim ORDER BY deadline,mint`;
}

export function liveSql(start:string,rows:number,quotes:Quote[]){
  return sql`${windows(start,rows,true)}
    INSERT INTO public.k3_checkpoints(mint,first_seen_at,horizon_min,status_at_read,
      locked_by_observation,observed_at,pool,provider,cap_origin,price_usd,cap_usd,liq_usd)
    SELECT d.mint,d.first_seen_at,d.minutes,d.status,coalesce(c.locked_at<=q.stamp,false),
      q.stamp,q.pool,'dexscreener',q.origin,q.price,q.cap,q.liq
    FROM jsonb_to_recordset(${JSON.stringify(quotes)}::jsonb)
      q(mint text,minutes int,stamp timestamptz,pool text,origin text,price float8,cap float8,liq float8)
    JOIN due d USING(mint,minutes)
    LEFT JOIN public.conf80_locks c ON c.mint=d.mint
    LEFT JOIN public.k3_checkpoints a ON a.mint=d.mint AND a.first_seen_at=d.first_seen_at AND a.horizon_min=0
    WHERE q.stamp BETWEEN d.target AND d.deadline AND q.stamp<=statement_timestamp()
      AND q.pool IS NOT NULL AND (a.pool IS NULL OR a.pool=q.pool)
    ORDER BY d.deadline,d.mint LIMIT coalesce((SELECT remaining FROM quota),0)
    ON CONFLICT DO NOTHING RETURNING 1`;
}

export function checkpointSql(start:string,rows:number){
  return sql`${windows(start,rows,false)}, picked AS MATERIALIZED (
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
            AND h.observed_at BETWEEN d.target AND d.deadline
          UNION ALL
          SELECT r.fetched_at,r.parsed->>'cap_origin',nullif(r.parsed->>'pool_address',''),
            (r.parsed->>'price_usd')::float8,(r.parsed->>'mcap_usd')::float8,
            CASE WHEN jsonb_typeof(r.parsed->'liq_usd')='number' THEN (r.parsed->>'liq_usd')::float8 END
          FROM public.capture_snapshots s JOIN public.capture_sources r ON r.snapshot_id=s.id AND r.mint=s.mint
          WHERE s.mint=d.mint AND r.status='ok' AND s.completed_at<=statement_timestamp()
            AND r.fetched_at BETWEEN d.target AND d.deadline
            AND jsonb_typeof(r.parsed->'price_usd')='number' AND jsonb_typeof(r.parsed->'mcap_usd')='number'
          UNION ALL
          SELECT (j->>'observedAt')::timestamptz,j->>'capOrigin',nullif(j->>'poolAddress',''),
            (j->>'priceUsd')::float8,(j->>'mcapUsd')::float8,
            CASE WHEN jsonb_typeof(j->'liqUsd')='number' THEN (j->>'liqUsd')::float8 END
          FROM (
            SELECT coalesce(u.payload->'snap',u.payload) AS j FROM public.token_checks u
            WHERE u.mint=d.mint AND u.checked_at BETWEEN d.target AND d.deadline+interval '4 minutes'
            UNION ALL
            SELECT m.payload FROM public.market_cache m
            WHERE m.cache_key='dex:'||d.mint AND m.fetched_at BETWEEN d.target AND d.deadline+interval '4 minutes'
          ) snap
          WHERE jsonb_typeof(j->'priceUsd')='number' AND jsonb_typeof(j->'mcapUsd')='number'
            AND (NOT j ? 'priceObservedAt' OR j->>'priceObservedAt'=j->>'observedAt')
            AND j->>'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$'
        ) x
        WHERE stamp BETWEEN d.target AND d.deadline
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
  const execute=(query:ReturnType<typeof checkpointSql>)=>db.transaction(async tx=>{
    await tx.execute(sql`SET LOCAL statement_timeout='750ms'`);
    const lock=await tx.execute(sql`SELECT pg_try_advisory_xact_lock(34190,3) AS held`);
    if(asRows<{held:boolean}>(lock)[0]?.held!==true) return [];
    return asRows<Record<string,unknown>>(await tx.execute(query));
  });
  // No Neon transaction stays open during HTTP.
  try {
    const slots=await execute(claimSql(cfg.start,cfg.rows)) as (Slot & {tick:string})[];
    if(slots.length){
      const {quotes,calls,cooldown}=await liveBatches(slots);
      if(cooldown) await db.execute(sql`INSERT INTO public.k3_dex_ticks(tick,kind,until_at)
        VALUES (${new Date(slots[0].tick).toISOString()}::timestamptz,'429',
          statement_timestamp()+${cooldown}*interval '1 second') ON CONFLICT DO NOTHING`);
      const inserted=quotes.length?(await execute(liveSql(cfg.start,cfg.rows,quotes))).length:0;
      console.info("[K3 live]",{calls,cooldown,inserted});
    }
  } catch { console.warn("[K3] live sample skipped"); }
  try {
    const [result]=await execute(checkpointSql(cfg.start,cfg.rows));
    if(result) console.info("[K3]",result);
  } catch { console.warn("[K3] stored sample skipped"); }
}
