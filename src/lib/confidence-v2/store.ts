import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
import {scoreV2,type Evidence} from "./model";

// Cap at 120 per invocation, no provider calls. One immutable snapshot per 30-minute bucket.
export const candidateSql = `
WITH candidates AS MATERIALIZED (
  SELECT t.mint,t.symbol,t.confidence,t.confidence_pending,t.last_mcap_usd mc,(t.market_receipt#>>'{fields,liq}')::float8 liq,t.mcap_at,
    t.first_seen_at,t.pair_created_at,t.graduated,t.rugcheck_normalised,t.top10_pct,t.insider_supply_pct,
    t.mint_revoked,t.freeze_revoked,t.rug_full_at,t.last_buys_m5,t.last_sells_m5,t.last_vol_m5,t.last_vol_h1,
    c.locked_at,c.entry_confidence,c.entry_mcap_usd,prev.evaluated_at prior_eval
  FROM tokens t LEFT JOIN conf80_locks c USING(mint)
  LEFT JOIN LATERAL (SELECT evaluated_at FROM keel_confidence_v2 v WHERE v.mint=t.mint ORDER BY bucket DESC LIMIT 1) prev ON true
  WHERE t.mcap_at BETWEEN now()-interval '20 minutes' AND now()
    AND t.market_receipt->>'status'='valid' AND t.market_receipt->>'v'='1' AND t.market_receipt->>'mint'=t.mint
    AND t.market_receipt->>'baseMint'=t.mint AND t.market_receipt->>'capOrigin' LIKE '%.marketCap'
    AND (t.market_receipt#>>'{fields,mc}')::float8=t.last_mcap_usd
    AND abs((t.market_receipt->>'observedAt')::float8-extract(epoch from t.mcap_at)*1000)<1
    AND (t.market_receipt->>'receivedAt')::float8 <= extract(epoch from now())*1000
    AND t.last_mcap_usd>0
    AND ((t.last_mcap_usd BETWEEN 11000 AND 15000000 AND (t.confidence>=60 OR c.mint IS NOT NULL))
      OR (prev.evaluated_at>=now()-interval '24 hours' AND (SELECT f.evaluated_at FROM keel_confidence_v2 f WHERE f.mint=t.mint ORDER BY f.bucket LIMIT 1)>=now()-interval '25 hours'))
    AND NOT EXISTS(SELECT 1 FROM keel_confidence_v2 v WHERE v.mint=t.mint AND v.bucket=date_bin(interval '30 minutes',now(),timestamptz '2000-01-01'))
    AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint AND q.observed_at=t.mcap_at)
  ORDER BY prev.evaluated_at NULLS FIRST, t.mcap_at DESC,t.mint LIMIT 120
)
SELECT z.*,now() evaluated_at,date_bin(interval '30 minutes',now(),timestamptz '2000-01-01') bucket,
 g.observed_at rank_at,g.mcap_usd rank_mc,g.liq_usd rank_liq,g.holder_count holders,g.bundler_rate bundler,g.dev_hold_rate dev,g.metrics->>'exchange' exchange,
 p.holder_count prior_holders,p.mcap_usd prior_mc,p.liq_usd prior_liq,
 h.peak_holders,h.peak_mc,h.peak_liq,
 EXISTS(SELECT 1 FROM token_score_history s WHERE s.mint=z.mint AND s.source='rank' AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at) AND s.observed_at BETWEEN greatest(z.first_seen_at,now()-interval '7 days') AND g.observed_at AND s.metrics->>'exchange'='pump' AND g.metrics->>'exchange'='pump_amm') migration_observed,
 w.wallet_count,th.thesis_count
FROM candidates z
LEFT JOIN LATERAL (SELECT observed_at,mcap_usd,liq_usd,holder_count,bundler_rate,dev_hold_rate,metrics FROM token_score_history s WHERE s.mint=z.mint AND s.source='rank' AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at) AND s.observed_at BETWEEN now()-interval '15 minutes' AND now() ORDER BY observed_at DESC,id DESC LIMIT 1) g ON true
LEFT JOIN LATERAL (SELECT mcap_usd,liq_usd,holder_count FROM token_score_history s WHERE s.mint=z.mint AND s.source='rank' AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at) AND s.metrics->>'exchange'=g.metrics->>'exchange' AND s.observed_at BETWEEN g.observed_at-interval '20 minutes' AND g.observed_at-interval '3 minutes' ORDER BY observed_at DESC,id DESC LIMIT 1) p ON true
LEFT JOIN LATERAL (SELECT max(holder_count) peak_holders,max(mcap_usd) peak_mc,max(liq_usd) peak_liq FROM token_score_history s WHERE s.mint=z.mint AND s.source='rank' AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at) AND s.metrics->>'exchange'=g.metrics->>'exchange' AND s.observed_at BETWEEN g.observed_at-interval '6 hours' AND g.observed_at) h ON true
LEFT JOIN LATERAL (SELECT count(DISTINCT r.wallet)::int wallet_count FROM raw_events r JOIN wallets w ON w.address=r.wallet WHERE r.mint=z.mint AND r.side='buy' AND NOT coalesce(r.err,false) AND r.ingested_at<=now() AND r.block_time BETWEEN now()-interval '6 hours' AND now()) w ON true
LEFT JOIN LATERAL (SELECT count(*)::int thesis_count FROM keel_research_theses th WHERE th.mint=z.mint AND th.published_at<=now() AND th.received_at<=now() AND th.published_at>=now()-interval '24 hours') th ON true
`;
type R=Record<string,unknown>;
const num=(v:unknown)=>v==null?null:Number.isFinite(Number(v))?Number(v):null;
const stamp=(v:unknown)=>v==null?0:+new Date(String(v));
export function evaluateRow(r:R){
  const n=(k:string)=>num(r[k]), now=stamp(r.evaluated_at), buys=n("last_buys_m5"),sells=n("last_sells_m5");
  const x:Evidence={mc:n("mc")!,liq:n("liq"),rankMc:n("rank_mc"),rankLiq:n("rank_liq"),ageHours:Math.max(0,(now-stamp(r.first_seen_at))/3600000),v1:n("confidence"),pending:r.confidence_pending!=null,
    risk:n("rugcheck_normalised"),top:n("top10_pct"),insiders:n("insider_supply_pct"),revoked:r.mint_revoked===false||r.freeze_revoked===false?false:r.mint_revoked===true&&r.freeze_revoked===true?true:null,
    safetyFresh:stamp(r.rug_full_at)>0&&now-stamp(r.rug_full_at)>=0&&now-stamp(r.rug_full_at)<=3600000,
    holders:n("holders"),priorHolders:n("prior_holders"),peakHolders:n("peak_holders"),priorMc:n("prior_mc"),priorLiq:n("prior_liq"),peakMc:n("peak_mc"),peakLiq:n("peak_liq"),
    buyShare:buys!=null&&sells!=null&&buys+sells>=10?buys/(buys+sells):null,buys,sells,vol5:n("last_vol_m5"),vol60:n("last_vol_h1"),graduated:r.graduated===true,migrationObserved:r.migration_observed===true,
    walletCount:n("wallet_count")??0,theses:n("thesis_count"),bundler:n("bundler"),dev:n("dev"),rankFresh:r.rank_at!=null,matchingHistory:r.prior_mc!=null&&r.peak_mc!=null,quoteRankGapMs:r.rank_at!=null?Math.abs(stamp(r.rank_at)-stamp(r.mcap_at)):null};
  const result=scoreV2(x);
  return {mint:r.mint,bucket:r.bucket,evaluated_at:r.evaluated_at,quote_at:r.mcap_at,mc:x.mc,liq:x.liq,v1:x.v1,score:result.score,evidence:result.evidence,label:result.label,details:{...result,revision:"2.1",inputs:x,symbol:r.symbol,rankAt:r.rank_at,lockAt:r.locked_at,lockMc:r.entry_mcap_usd,lockConfidence:r.entry_confidence}};
}
export async function runConfidenceV2(db:AppDb,deadline:number){
  if(Date.now()+1200>=deadline)return {note:"partial deadline"};
  const rows=asRows<R>(await db.execute(sql.raw(candidateSql)));
  if(Date.now()+800>=deadline)return {note:"partial deadline"};
  const data=rows.map(evaluateRow);
  if(!data.length)return {saved:0};
  const inserted=asRows(await db.execute(sql`INSERT INTO keel_confidence_v2(mint,bucket,evaluated_at,quote_at,mc,liq,v1,score,evidence,label,details)
  SELECT mint,bucket,evaluated_at,quote_at,mc,liq,v1,score,evidence,label,details FROM jsonb_to_recordset(${JSON.stringify(data)}::jsonb)
  AS x(mint text,bucket timestamptz,evaluated_at timestamptz,quote_at timestamptz,mc float8,liq float8,v1 int,score int,evidence int,label text,details jsonb)
  ON CONFLICT(mint,bucket) DO NOTHING RETURNING mint`));
  return {saved:inserted.length,requested:rows.length};
}
