import {sql,type SQL} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asDate,asNumber,asRows} from "@/lib/db/rows";
import {CONF80_MIN_MCAP_USD,ENTRY_MAX_MCAP_USD} from "@/lib/market-bands";

const CURVE="'pump','pumpfun','pump.fun','meteoradbc','meteora_virtual_curve','launchlab','raydium_launchlab','ray_launchpad'";
const AMM="'pump_amm','pumpswap','pump.amm','ray_v4','ray_v2','ray_clmm','raydium','meteora_damm_v2','meteora_dlmm','meteora_dlmm_pro','meteora_amm','meteora','orca'";
const mcap=(expr:string)=>sql.raw(`CASE WHEN jsonb_typeof(${expr})='number' THEN (${expr.replace(/->'([^']+)'$/, "->>'$1'")})::float8 END`);
const currentAMM=sql.raw(`(t.graduated OR lower(t.gmgn->>'exchange') IN (${AMM}) OR lower(t.dex_id) IN (${AMM}))`);
const candidateCols=sql`t.mint,coalesce(t.first_seen_received_at,t.first_seen_at) seen_at`;

/** Only timestamped curve → AMM witnesses qualify. An AMM flag or a mint suffix,
 * a changed pool age, and a curve quote that arrived after a known AMM never qualify.
 * Persisted check/history records are the source of truth; no new provider or schema. */
function transitionCTEs(candidates:SQL){return sql`
 WITH candidates AS MATERIALIZED (${candidates}),
 captured AS MATERIALIZED (
   SELECT c.*,greatest(c.seen_at,w.first_buy) capture_at FROM candidates c
   JOIN LATERAL (SELECT min(greatest(r.block_time,r.ingested_at)) first_buy
      FROM raw_events r JOIN wallets w ON w.address=r.wallet
      WHERE r.mint=c.mint AND r.side='buy' AND NOT COALESCE(r.err,false)
        AND r.block_time<=now() AND r.ingested_at<=now()) w ON w.first_buy IS NOT NULL
 ),
 history AS MATERIALIZED (
   SELECT c.mint,h.at,h.venue,h.mc,h.liq,'provider history'::text source,k.kind
   FROM captured c CROSS JOIN (VALUES ('curve'),('amm')) k(kind)
   JOIN LATERAL (
     SELECT h.observed_at at,lower(h.metrics->>'exchange') venue,h.mcap_usd mc,h.liq_usd liq
     FROM token_score_history h WHERE h.mint=c.mint AND h.observed_at<=now()
       AND h.observed_at>=CASE WHEN k.kind='curve' THEN c.capture_at ELSE '-infinity'::timestamptz END
       AND h.source IN ('rank','info','watch') AND h.mcap_usd>0
       AND CASE WHEN k.kind='curve' THEN lower(h.metrics->>'exchange') IN (${sql.raw(CURVE)})
           ELSE lower(h.metrics->>'exchange') IN (${sql.raw(AMM)}) END
       AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=h.mint AND q.observed_at=h.observed_at)
     ORDER BY h.observed_at,h.id LIMIT 1
   ) h ON true
   UNION ALL
   SELECT c.mint,h.at,h.venue,h.mc,h.liq,'direct check',k.kind
   FROM captured c CROSS JOIN (VALUES ('curve'),('amm')) k(kind)
   JOIN LATERAL (
     SELECT a.at,COALESCE(lower(s.snap->>'dexId'),'migration flag') venue,
       ${mcap("s.snap->'mcapUsd'")} mc,${mcap("s.snap->'liqUsd'")} liq
     FROM token_checks ch
     CROSS JOIN LATERAL(SELECT COALESCE(ch.payload->'snap',ch.payload) snap) s
     CROSS JOIN LATERAL(SELECT CASE WHEN jsonb_typeof(s.snap->'marketReceipt'->'observedAt')='number'
       AND (s.snap->'marketReceipt'->>'observedAt')::float8 BETWEEN 1 AND extract(epoch FROM ch.checked_at)*1000
       THEN to_timestamp((s.snap->'marketReceipt'->>'observedAt')::float8/1000) ELSE ch.checked_at END at) a
     WHERE ch.mint=c.mint AND ch.checked_at<=now()
       AND ch.checked_at>=CASE WHEN k.kind='curve' THEN c.capture_at ELSE '-infinity'::timestamptz END
       AND (s.snap->>'baseMint' IS NULL OR s.snap->>'baseMint'=c.mint)
       AND CASE WHEN jsonb_typeof(s.snap->'marketReceipt'->'observedAt')='number' THEN
         (s.snap->'marketReceipt'->>'observedAt')::float8 BETWEEN 1 AND extract(epoch FROM ch.checked_at)*1000 ELSE true END
       AND (${mcap("s.snap->'mcapUsd'")}>0 OR ${mcap("s.snap->'priceUsd'")}>0)
       AND CASE WHEN k.kind='curve' THEN lower(s.snap->>'dexId') IN (${sql.raw(CURVE)})
         AND s.snap->>'migrated' IS DISTINCT FROM 'true' AND a.at>=c.capture_at
         ELSE s.snap->>'migrated'='true' OR lower(s.snap->>'dexId') IN (${sql.raw(AMM)}) END
       AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=ch.mint AND q.observed_at IN (ch.checked_at,a.at))
     ORDER BY ch.checked_at,ch.id LIMIT 1
   ) h ON true
 ), firsts AS MATERIALIZED (
   SELECT DISTINCT ON (mint,kind) mint,kind,at,venue,mc,liq,source
   FROM history JOIN captured USING(mint) WHERE history.kind='amm' OR history.at>=captured.capture_at ORDER BY mint,kind,at,source,venue
 ), verified AS (
   SELECT c.mint,c.seen_at,p.at curve_at,p.venue curve_venue,p.mc curve_mc,p.source curve_source,
      a.at amm_at,a.venue amm_venue,a.mc amm_mc,a.liq amm_liq,a.source amm_source
   FROM captured c JOIN firsts p ON p.mint=c.mint AND p.kind='curve'
     JOIN firsts a ON a.mint=c.mint AND a.kind='amm'
   WHERE p.at>=c.capture_at AND a.at>p.at
 )`;}

const fresh=sql`(t.mcap_at BETWEEN now()-interval '2 hours' AND now() AND t.mcap_at=t.price_at AND t.last_mcap_usd>0)`;
const active=sql`(t.status IN ('watching','candidate'))`;
const band=sql`(t.last_mcap_usd BETWEEN ${CONF80_MIN_MCAP_USD} AND ${ENTRY_MAX_MCAP_USD} AND t.last_liq_usd>=8500)`;

export type GraduationToken={mint:string;symbol:string|null;name:string|null;image_url:string|null;seenAt:number;curveAt:number;curveVenue:string;curveMc:number|null;curveSource:string;ammAt:number;ammVenue:string;ammMc:number|null;ammLiq:number|null;ammSource:string;mc:number|null;liq:number|null;confidence:number|null;quoteAt:number|null;lockedAt:number|null;state:"market-ready"|"surviving"|"low-mc"|"stale"|"archived";survived24h:boolean};
export type GraduationWatch={observedAt:number;total:number;alive:number;ready:number;unlocked:number;unlockedReady:number;stale:number;low:number;archived:number;survived24h:number;rows:GraduationToken[]};
function row(r:Record<string,unknown>):GraduationToken{
 const ms=(x:unknown)=>asDate(x)?.getTime()??null;
 return {mint:String(r.mint),symbol:r.symbol==null?null:String(r.symbol),name:r.name==null?null:String(r.name),image_url:r.image_url==null?null:String(r.image_url),
  seenAt:ms(r.seen_at)!,curveAt:ms(r.curve_at)!,curveVenue:String(r.curve_venue),curveMc:asNumber(r.curve_mc),curveSource:String(r.curve_source),
  ammAt:ms(r.amm_at)!,ammVenue:String(r.amm_venue),ammMc:asNumber(r.amm_mc),ammLiq:asNumber(r.amm_liq),ammSource:String(r.amm_source),
  mc:asNumber(r.last_mcap_usd),liq:asNumber(r.last_liq_usd),confidence:asNumber(r.confidence),quoteAt:ms(r.mcap_at),lockedAt:ms(r.locked_at),state:r.state as GraduationToken["state"],survived24h:r.survived24h===true};
}
const classified=sql`
 SELECT v.*,t.symbol,t.name,t.image_url,t.last_mcap_usd,t.last_liq_usd,t.confidence,t.mcap_at,c.locked_at,
   CASE WHEN NOT ${active} THEN 'archived'
     WHEN NOT COALESCE(${fresh},false) THEN 'stale'
     WHEN t.last_mcap_usd<5000 THEN 'low-mc'
     WHEN ${band} THEN 'market-ready' ELSE 'surviving' END state,
   COALESCE(${active} AND ${fresh} AND t.last_mcap_usd>=5000 AND v.amm_at<=now()-interval '24 hours',false) survived24h
 FROM verified v JOIN tokens t USING(mint) LEFT JOIN conf80_locks c USING(mint)
`;

/** Recent captures incl. dead/stale for counts, and older still-active AMM survivors.
 * Only run on the dedicated filter, cached by the page. A single capped result is
 * returned; history never leaves Postgres. */
export async function loadGraduationWatch(db:AppDb):Promise<GraduationWatch>{
 const result=asRows<Record<string,unknown>>(await db.execute(sql`
 ${transitionCTEs(sql`SELECT ${candidateCols} FROM tokens t WHERE t.first_seen_at<=now() AND (${currentAMM} OR (${active} AND ${fresh} AND t.last_mcap_usd>=5000 AND EXISTS(
   SELECT 1 FROM token_score_history h WHERE h.mint=t.mint AND lower(h.metrics->>'exchange') IN (${sql.raw(AMM)}))))
   AND (t.first_seen_at>=now()-interval '7 days' OR (${active} AND ((${fresh} AND t.last_mcap_usd>=5000) OR t.gmgn_at>=now()-interval '30 minutes')))`)}
 , classified AS MATERIALIZED (${classified}),
 totals AS (SELECT count(*) total,count(*) FILTER(WHERE state IN ('market-ready','surviving')) alive,
   count(*) FILTER(WHERE state='market-ready') ready,count(*) FILTER(WHERE locked_at IS NULL) unlocked,
   count(*) FILTER(WHERE state='market-ready' AND locked_at IS NULL) unlocked_ready,
   count(*) FILTER(WHERE state='stale') stale,count(*) FILTER(WHERE state='low-mc') low,
   count(*) FILTER(WHERE state='archived') archived,count(*) FILTER(WHERE survived24h) survived24h FROM classified),
 balanced AS MATERIALIZED (
   SELECT * FROM (
     SELECT * FROM classified WHERE state IN ('market-ready','surviving') AND NOT survived24h
     ORDER BY (state='market-ready' AND locked_at IS NULL) DESC,(state='market-ready') DESC,amm_at DESC,mint LIMIT 15
   ) recent UNION ALL SELECT * FROM (
     SELECT * FROM classified WHERE state IN ('market-ready','surviving') AND survived24h
     ORDER BY (state='market-ready' AND locked_at IS NULL) DESC,(state='market-ready') DESC,amm_at DESC,mint LIMIT 15
   ) older
 ), selected AS (
   SELECT * FROM balanced UNION ALL SELECT * FROM (
     SELECT c.* FROM classified c WHERE c.state IN ('market-ready','surviving') AND NOT EXISTS(SELECT 1 FROM balanced b WHERE b.mint=c.mint)
     ORDER BY (c.state='market-ready' AND c.locked_at IS NULL) DESC,(c.state='market-ready') DESC,c.amm_at DESC,c.mint LIMIT greatest(0,30-(SELECT count(*) FROM balanced))
   ) remainder
 )
 SELECT totals.*,now() observed_at,COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.survived24h,(s.state='market-ready' AND s.locked_at IS NULL) DESC,(s.state='market-ready') DESC,s.amm_at DESC,s.mint) FROM selected s),'[]'::jsonb) items FROM totals`))[0]??{};
 const n=(x:string)=>asNumber(result[x])??0;
 const items=typeof result.items==="string"?JSON.parse(result.items):result.items;
 return {observedAt:asDate(result.observed_at)?.getTime()??Date.now(),total:n("total"),alive:n("alive"),ready:n("ready"),unlocked:n("unlocked"),unlockedReady:n("unlocked_ready"),stale:n("stale"),low:n("low"),archived:n("archived"),survived24h:n("survived24h"),rows:Array.isArray(items)?items.map(row):[]};
}
export async function graduationForMint(db:AppDb,mint:string):Promise<GraduationToken|null>{
 const r=asRows<Record<string,unknown>>(await db.execute(sql`${transitionCTEs(sql`SELECT ${candidateCols} FROM tokens t WHERE t.mint=${mint}`)} ${classified}`))[0];
 return r?row(r):null;
}

/** Select recheck hints, not entries. Rank is never treated as an authoritative quote.
 * One of the existing priority slots can pick up a new graduation even before
 * confidence reaches 70. Old quiet/dead/archived tokens don't consume this lane.
 * A low-MC token can return via a fresh rank-market improvement; normal revival remains unchanged. */
export async function graduationRecheckMints(db:AppDb,limit:number):Promise<string[]>{
 if(limit<=0)return [];
 const rank=sql`(t.gmgn_at BETWEEN now()-interval '12 minutes' AND now() AND
   CASE WHEN jsonb_typeof(t.gmgn->'at')='number' THEN (t.gmgn->>'at')::numeric BETWEEN extract(epoch FROM now()-interval '12 minutes')*1000 AND extract(epoch FROM now())*1000 ELSE false END
   AND ${mcap("t.gmgn->'mcapUsd'")} BETWEEN ${CONF80_MIN_MCAP_USD} AND ${ENTRY_MAX_MCAP_USD}
   AND ${mcap("t.gmgn->'liqUsd'")}>=8500
   AND lower(t.gmgn->>'exchange') IN (${sql.raw(AMM)}))`;
 return db.transaction(async tx=>{
  await tx.execute(sql`SET LOCAL statement_timeout='1800ms'`);
 const rs=asRows<{mint:string}>(await tx.execute(sql`
 ${transitionCTEs(sql`SELECT ${candidateCols} FROM tokens t WHERE ${currentAMM} AND ${active} AND NOT t.sniper_hold
   AND (t.last_checked_at IS NULL OR t.last_checked_at<now()-interval '15 minutes' OR (${rank} AND t.last_checked_at<now()-interval '5 minutes'))
   AND (${rank} OR (${band} AND (t.mcap_at IS NULL OR t.mcap_at<=now())))
   AND NOT EXISTS(SELECT 1 FROM token_checks k WHERE k.mint=t.mint AND k.checked_at>=now()-CASE WHEN ${rank} THEN interval '5 minutes' ELSE interval '15 minutes' END
     AND k.stage IN ('gain_refresh','gain_refresh_unavailable','trade_recheck','market_evidence_unavailable'))
   ORDER BY COALESCE(${rank},false) DESC,
     CASE WHEN ${rank} THEN t.gmgn_at END DESC NULLS LAST,
     md5(t.mint||floor(extract(epoch FROM now())/600)::text),t.mint LIMIT 36`)}
 SELECT v.mint FROM verified v JOIN tokens t USING(mint) LEFT JOIN conf80_locks c USING(mint)
 WHERE (v.amm_at>=now()-interval '72 hours' OR EXISTS(SELECT 1 FROM raw_events r JOIN wallets w ON w.address=r.wallet AND w.enabled
    WHERE r.mint=v.mint AND r.side='buy' AND NOT r.err AND r.ingested_at BETWEEN now()-interval '6 hours' AND now() AND r.block_time>=v.amm_at))
 ORDER BY (c.mint IS NULL) DESC,v.amm_at DESC,t.last_checked_at ASC NULLS FIRST,v.mint LIMIT ${limit}`));
 return rs.map(r=>r.mint);
 });
}
