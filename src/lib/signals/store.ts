import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows,asDate,asJson} from "@/lib/db/rows";
import {evaluateEntry,type Entry,type Check} from "./entry";
import {blankToNull,httpsUrl} from "@/lib/logic/metadata";
import type {MarketReceipt} from "@/lib/logic/market-receipt.mjs";
const at=(v:unknown)=>asDate(v)?.getTime()??0;
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;

async function readCandidates(db:AppDb,now:number,liveOnly=false){
  const end=new Date(now).toISOString(),start=new Date(now-(liveOnly?300000:3600000)).toISOString();
  const rows=asRows<Record<string,unknown>>(await db.execute(sql`
    WITH sample AS MATERIALIZED (
      SELECT xmin::text AS revision,mint,symbol,name,image_url,confidence,confidence_pending,market_receipt,last_mcap_usd,last_liq_usd,
        last_price_usd,mcap_at,price_at,first_seen_at,pair_created_at,top10_pct,rug_insiders,insider_supply_pct,
        total_holders,rugcheck_normalised,rug_full_at,mint_revoked,freeze_revoked,gmgn_at,gmgn->'at' AS flow_clock,gmgn->'flow' AS flow
      FROM tokens WHERE mcap_at BETWEEN ${start}::timestamptz AND ${end}::timestamptz
        AND confidence BETWEEN ${liveOnly?80:70} AND 100 AND status IN ('watching','candidate')
      ORDER BY (mcap_at>=${new Date(now-300000).toISOString()}::timestamptz) DESC,confidence DESC,mcap_at DESC,mint LIMIT 120
    )
    SELECT t.*,c.entry_confidence,c.entry_mcap_usd,c.locked_at,m.wallet_count,
      (EXISTS(SELECT 1 FROM intel_entries e WHERE e.mint=t.mint AND e.excluded_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM conf80_lock_audit_flags f WHERE f.mint=t.mint AND f.locked_at=c.locked_at)
      OR EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint
        AND q.observed_at BETWEEN t.mcap_at-interval '15 minutes' AND t.mcap_at)
      OR c.holders_unverified IS TRUE OR c.relock IS TRUE OR t.price_at IS DISTINCT FROM t.mcap_at) AS blocked,
      points.checks
    FROM sample t LEFT JOIN conf80_locks c USING(mint) LEFT JOIN multi_intel m USING(mint)
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('receipt',snap->'marketReceipt','at',floor(extract(epoch from checked_at)*1000),
        'buys',snap->'buysM5','sells',snap->'sellsM5','volume',snap->'volM5')) AS checks
      FROM (SELECT checked_at,coalesce(payload->'snap',payload) snap FROM token_checks
        WHERE mint=t.mint AND checked_at BETWEEN t.mcap_at-interval '15 minutes' AND ${end}::timestamptz
        ORDER BY checked_at DESC,id DESC LIMIT 12) p
    ) points ON true`));
  return rows.map(r=>({...evaluateEntry({
    revision:String(r.revision),mint:String(r.mint),symbol:typeof r.symbol==="string"?r.symbol:null,conf:Number(r.confidence),
    pending:r.confidence_pending!=null,receipt:asJson<MarketReceipt>(r.market_receipt),
    cap:num(r.last_mcap_usd),liq:num(r.last_liq_usd),price:num(r.last_price_usd),at:at(r.mcap_at),
    checks:asJson<Check[]>(r.checks)??[],wallets:Number(r.wallet_count??0),lockConf:num(r.entry_confidence),
    lockCap:num(r.entry_mcap_usd),lockAt:at(r.locked_at)||null,blocked:r.blocked!==false,
    top:num(r.top10_pct),insiders:num(r.rug_insiders),share:num(r.insider_supply_pct),holders:num(r.total_holders),
    rug:num(r.rugcheck_normalised),rugAt:at(r.rug_full_at),revoked:r.mint_revoked===true&&r.freeze_revoked===true,
    born:at(r.pair_created_at??r.first_seen_at),flow:num(r.flow),flowAt:num(r.flow_clock)??0,
  },now),name:blankToNull(typeof r.name==="string"?r.name:null),imageUrl:httpsUrl(r.image_url)})).sort((a,b)=>Number(b.ready)-Number(a.ready)||(b.score??-1)-(a.score??-1)||b.at-a.at);
}

export type EntryView=Entry & {name:string|null;imageUrl:string|null};
export async function candidates(db:AppDb,now:number){
  return (await readCandidates(db,now)).map(row=>({...row,revision:undefined}));
}

export async function scanEntries(db:AppDb){
  const entries=await readCandidates(db,Date.now(),true);
  const ready=entries.filter(e=>e.ready).map(({name,imageUrl,...e})=>e);
  if(!ready.length)return {checked:entries.length,surfaced:0};
  // One immutable surface per mint per IST day. Compare the exact quote again at write time.
  const inserted=asRows(await db.execute(sql`
    INSERT INTO keel_entry_signals_v1(mint,session_day,surfaced_at,quote_at,surfaced_mc,score,evidence)
    SELECT t.mint,(now() AT TIME ZONE 'Asia/Kolkata')::date,now(),t.mcap_at,t.last_mcap_usd,(e->>'score')::int,e-'revision'
    FROM jsonb_array_elements(${JSON.stringify(ready)}::jsonb) AS e JOIN tokens t ON t.mint=e->>'mint'
    WHERE t.xmin::text=e->>'revision' AND t.mcap_at BETWEEN now()-interval '5 minutes' AND now()
      AND floor(extract(epoch from t.mcap_at)*1000)=(e->>'at')::bigint AND t.last_mcap_usd=(e->>'mc')::float8
      AND t.last_liq_usd=(e->>'liq')::float8 AND t.confidence=(e->>'conf')::int AND t.confidence_pending IS NULL
      AND t.status IN ('candidate','watching') AND t.market_receipt->>'pool'=e->>'pool'
      AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint
        AND q.observed_at BETWEEN t.mcap_at-interval '15 minutes' AND t.mcap_at)
      AND NOT EXISTS(SELECT 1 FROM keel_entry_signals_v1 s WHERE s.mint=t.mint AND s.quote_at=t.mcap_at)
    ON CONFLICT (mint,session_day) DO NOTHING RETURNING mint`));
  return {checked:entries.length,surfaced:inserted.length};
}
export type Signal={at:number;entry:EntryView};
export async function inbox(db:AppDb){
  const rows=asRows<{surfaced_at:unknown;evidence:Entry;name:string|null;image_url:string|null;symbol:string|null}>(await db.execute(sql`
    SELECT s.surfaced_at,s.evidence,t.symbol,t.name,t.image_url FROM keel_entry_signals_v1 s LEFT JOIN tokens t USING(mint)
    WHERE s.surfaced_at>=now()-interval '24 hours' AND s.surfaced_at<=now() ORDER BY s.surfaced_at DESC,s.mint LIMIT 100`));
  return rows.map(r=>({at:at(r.surfaced_at),entry:{...r.evidence,symbol:blankToNull(r.symbol)??r.evidence.symbol,name:blankToNull(r.name),imageUrl:httpsUrl(r.image_url)}}));
}
