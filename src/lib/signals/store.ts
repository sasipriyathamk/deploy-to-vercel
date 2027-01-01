import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows,asDate,asJson} from "@/lib/db/rows";
import {evaluateEntry,type Entry,type Check,type PriorSignal,type Survival} from "./entry";
import {blankToNull,httpsUrl} from "@/lib/logic/metadata";
import {loadRug,RateLimitError,type RugReport} from "@/lib/market";
import {validMarketReceipt,trueMarketCap,type MarketReceipt} from "@/lib/logic/market-receipt.mjs";
import {RUNNER_QUOTE_JOIN_SQL,RUNNER_QUALIFICATION_SQL,RUNNER_LIMIT,OTHER_LIMIT} from "./priority";
import {safetyRefreshCandidate,safetyCoverageBatch} from "./entry-state";
const at=(v:unknown)=>asDate(v)?.getTime()??0;
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;

async function readCandidates(db:AppDb,now:number,liveOnly=false,targetMint?:string){
  const end=new Date(now).toISOString(),start=new Date(now-(liveOnly?300000:3600000)).toISOString();
  const rows=asRows<Record<string,unknown>>(await db.execute(sql`
    WITH runners AS MATERIALIZED (
      SELECT t.mint,q.mc runner_mc,q.at runner_at,q.mc/c.entry_mcap_usd runner_multiple
      FROM conf80_locks c JOIN tokens t USING(mint) LEFT JOIN intel_live l USING(mint)
      ${sql.raw(RUNNER_QUOTE_JOIN_SQL)}
      WHERE ${sql.raw(RUNNER_QUALIFICATION_SQL)} ${targetMint?sql`AND t.mint=${targetMint}`:sql``}
    ), eligible AS MATERIALIZED (
      SELECT t.xmin::text AS revision,t.mint,t.symbol,t.name,t.image_url,t.confidence,t.confidence_pending,t.market_receipt,t.last_mcap_usd,t.last_liq_usd,
        t.last_price_usd,t.mcap_at,t.price_at,t.first_seen_at,t.pair_created_at,t.ath_mcap_usd,t.ath_at,t.status,t.top10_pct,t.rug_insiders,t.insider_supply_pct,
        t.total_holders,t.rugcheck_normalised,t.rug_full_at,t.mint_revoked,t.freeze_revoked,t.gmgn_at,t.gmgn->'at' AS flow_clock,t.gmgn->'flow' AS flow,
        r.runner_mc,r.runner_at,r.runner_multiple,(c.mint IS NOT NULL) locked
      FROM tokens t LEFT JOIN runners r USING(mint) LEFT JOIN conf80_locks c USING(mint)
      WHERE ${targetMint?sql`t.mint=${targetMint}`:sql`(r.mint IS NOT NULL AND (NOT ${liveOnly} OR
          (t.status IN ('watching','candidate') AND t.mcap_at BETWEEN ${start}::timestamptz AND ${end}::timestamptz
            AND t.last_mcap_usd BETWEEN 11000 AND 15000000)))
        OR (r.mint IS NULL AND t.status IN ('watching','candidate')
          AND t.mcap_at BETWEEN ${start}::timestamptz AND ${end}::timestamptz
          AND t.confidence BETWEEN ${liveOnly?80:70} AND 100 AND t.last_mcap_usd BETWEEN 11000 AND 15000000)`}
    ), sample AS MATERIALIZED (
      ${targetMint?sql`SELECT t.* FROM eligible t`:sql`
      (SELECT t.* FROM eligible t WHERE t.runner_multiple IS NOT NULL
        ORDER BY (${liveOnly} AND t.confidence>=80) DESC,
          md5(t.mint || floor(extract(epoch from ${end}::timestamptz)/120)::text) LIMIT ${RUNNER_LIMIT})
      UNION ALL
      (SELECT t.* FROM eligible t WHERE t.runner_multiple IS NULL AND t.locked
        ORDER BY (t.mcap_at>=${new Date(now-300000).toISOString()}::timestamptz) DESC,
          md5(t.mint || floor(extract(epoch from ${end}::timestamptz)/120)::text) LIMIT ${OTHER_LIMIT})
      UNION ALL
      (SELECT t.* FROM eligible t WHERE t.runner_multiple IS NULL AND NOT t.locked
        ORDER BY (t.mcap_at>=${new Date(now-300000).toISOString()}::timestamptz) DESC,
          md5(t.mint || floor(extract(epoch from ${end}::timestamptz)/120)::text) LIMIT ${OTHER_LIMIT})`}
    )
    SELECT t.*,(SELECT count(*)::int FROM runners) runner_total,c.entry_confidence,c.entry_mcap_usd,c.locked_at,m.wallet_count,
      (EXISTS(SELECT 1 FROM intel_entries e WHERE e.mint=t.mint AND e.excluded_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM conf80_lock_audit_flags f WHERE f.mint=t.mint AND f.locked_at=c.locked_at)
      OR EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint
        AND q.observed_at BETWEEN t.mcap_at-interval '15 minutes' AND t.mcap_at)
      OR t.status NOT IN ('watching','candidate') OR c.holders_unverified IS TRUE OR c.relock IS TRUE) AS blocked,
      points.checks,prev.previous,survival.stats,rc.payload AS risk_report,rc.fetched_at AS risk_at
    FROM sample t LEFT JOIN conf80_locks c USING(mint) LEFT JOIN multi_intel m USING(mint)
    LEFT JOIN market_cache rc ON rc.cache_key='rug:v4:'||t.mint AND rc.fetched_at<=${end}::timestamptz
    LEFT JOIN LATERAL (
      SELECT s.surfaced_at,s.quote_at,s.evidence,
        jsonb_build_object('at',floor(extract(epoch from s.surfaced_at)*1000),'score',s.score,
          'quoteAt',floor(extract(epoch from s.quote_at)*1000),'baseScore',s.evidence->'baseScore',
          'share',s.evidence->'share','flow',s.evidence->'flow','wallets',s.evidence->'wallets',
          'pool',s.evidence->'pool') AS previous
      FROM keel_entry_signals_v1 s WHERE s.mint=t.mint AND s.surfaced_at<=${end}::timestamptz
      ORDER BY s.surfaced_at DESC LIMIT 1
    ) prev ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('receipt',receipt,'at',floor(extract(epoch from checked_at)*1000),
        'buys',buys,'sells',sells,'volume',volume)) AS checks
      FROM (
        SELECT checked_at,receipt, to_jsonb(buys) buys,to_jsonb(sells) sells,to_jsonb(volume) volume
        FROM keel_entry_observations WHERE mint=t.mint AND observed_at BETWEEN t.mcap_at-interval '15 minutes' AND t.mcap_at
        UNION ALL
        SELECT checked_at,snap->'marketReceipt',snap->'buysM5',snap->'sellsM5',snap->'volM5'
        FROM (SELECT checked_at,coalesce(payload->'snap',payload) snap FROM token_checks
          WHERE mint=t.mint AND checked_at BETWEEN t.mcap_at-interval '15 minutes' AND ${end}::timestamptz
          ORDER BY checked_at DESC,id DESC LIMIT 30) h
      ) p
    ) points ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('buckets',count(DISTINCT floor(extract(epoch from (o.observed_at-(${end}::timestamptz-interval '24 hours')))/21600)),
        'minMc',min((o.receipt->'fields'->>'mc')::float8),'minLiq',min(coalesce((o.receipt->'fields'->>'liq')::float8,0)),
        'pool',t.market_receipt->>'pool') stats
      FROM keel_entry_observations o
      WHERE coalesce(prev.surfaced_at,c.locked_at)<=${end}::timestamptz-interval '24 hours'
        AND o.mint=t.mint AND o.pool=t.market_receipt->>'pool'
        AND o.observed_at>=${end}::timestamptz-interval '24 hours' AND o.observed_at<${end}::timestamptz
        AND o.checked_at<=${end}::timestamptz
        AND o.receipt->>'source'='dexscreener' AND o.receipt->>'capOrigin'='dexscreener.marketCap'
        AND o.receipt->'fields'->>'mc' IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=o.mint AND q.observed_at=o.observed_at)
    ) survival ON true`));
  return rows.map(r=>{const risk=asJson<RugReport>(r.risk_report);return {...evaluateEntry({
    previous:asJson<PriorSignal>(r.previous),survival:asJson<Survival>(r.stats),revision:String(r.revision),mint:String(r.mint),symbol:typeof r.symbol==="string"?r.symbol:null,conf:Number(r.confidence),
    pending:r.confidence_pending!=null,receipt:at(r.price_at)===at(r.mcap_at)?asJson<MarketReceipt>(r.market_receipt):null,
    cap:num(r.last_mcap_usd),liq:num(r.last_liq_usd),price:num(r.last_price_usd),at:at(r.mcap_at),
    checks:asJson<Check[]>(r.checks)??[],wallets:Number(r.wallet_count??0),lockConf:num(r.entry_confidence),
    peak:num(r.ath_mcap_usd),peakAt:at(r.ath_at),lockCap:num(r.entry_mcap_usd),lockAt:at(r.locked_at)||null,blocked:r.blocked!==false,
    top:num(risk?.top10Pct),insiders:num(risk?.graphInsiders),share:num(risk?.insiderSupplyPct),holders:num(risk?.totalHolders),
    rug:num(risk?.normalised),rugAt:risk?.full===true?at(r.risk_at):0,rugged:risk?.rugged??null,
    revoked:risk?.mintRevoked===true&&risk?.freezeRevoked===true&&r.mint_revoked!==false&&r.freeze_revoked!==false,
    born:at(r.pair_created_at??r.first_seen_at),flow:num(r.flow),flowAt:num(r.flow_clock)??0,
  },now),runnerMultiple:num(r.runner_multiple),runnerMc:num(r.runner_mc),runnerAt:at(r.runner_at)||null,runnerTotal:Number(r.runner_total??0),name:blankToNull(typeof r.name==="string"?r.name:null),imageUrl:httpsUrl(r.image_url)}}).sort((a,b)=>Number(b.ready)-Number(a.ready)||(b.score??-1)-(a.score??-1)||b.at-a.at);
}

export type EntryView=Entry & {name:string|null;imageUrl:string|null;runnerMultiple?:number|null;runnerMc?:number|null;runnerAt?:number|null;runnerTotal?:number};
export async function candidates(db:AppDb,now:number){
  return (await readCandidates(db,now)).map(row=>({...row,revision:undefined}));
}

/** Read-only per-token view of the same evaluator, independent of desk sampling.
 * No provider fetches, alert capture, or gate changes. */
export async function entryForMint(db:AppDb,mint:string,now:number){
  const row=(await readCandidates(db,now,false,mint))[0];
  return row?{...row,revision:undefined}:null;
}

/** Refresh full RugCheck reports for displayed Scores rows whose report is missing or older than 50 minutes.
 * Bounded: at most 10 reports, ~25s total, stop early on rate limits or repeated failures. Never throws. */
const SAFETY_COVERAGE_BUDGET_MS=25_000;
const SAFETY_COVERAGE_CALL_MS=7_000;
async function refreshScoresSafetyCoverage(db:AppDb){
  const out={safetyCoverageDue:0,safetyCoverageTried:0,safetyCoverageOk:0,safetyCoverageFailed:0};
  const deadline=Date.now()+SAFETY_COVERAGE_BUDGET_MS;
  try{
    const displayed=await readCandidates(db,Date.now());
    const due=displayed.filter(e=>e.reasons.includes("Incomplete or stale safety checks"));
    const batch=safetyCoverageBatch(due,Date.now());
    out.safetyCoverageDue=safetyCoverageBatch(due,Date.now(),Number.MAX_SAFE_INTEGER).length;
    let misses=0;
    for(const mint of batch){
      if(Date.now()+SAFETY_COVERAGE_CALL_MS>deadline||misses>=3)break;
      out.safetyCoverageTried++;
      try{
        const report=await loadRug(db,mint,{fullOnly:true});
        if(report?.full){out.safetyCoverageOk++;misses=0;}else{out.safetyCoverageFailed++;misses++;}
      }catch(error){
        out.safetyCoverageFailed++;misses++;
        if(error instanceof RateLimitError)break;
      }
    }
  }catch{/* coverage refresh is best effort; the scan continues with stored evidence */}
  return out;
}

export async function scanEntries(db:AppDb){
  let entries=await readCandidates(db,Date.now(),true);
  // Spend at most one existing quota-gated, free full RugCheck request per scan;
  // never delay the lock collector or use cached job time as the report clock.
  const retry=safetyRefreshCandidate(entries,Date.now());
  let safetyRefresh=0;
  if(retry){
    try{const report=await loadRug(db,retry.mint,{fullOnly:true});if(report?.full){safetyRefresh=1;entries=await readCandidates(db,Date.now(),true)}}catch{/* quota or upstream error: fail closed */}
  }
  const coverageRefresh=await refreshScoresSafetyCoverage(db);
  if(coverageRefresh.safetyCoverageOk>0)entries=await readCandidates(db,Date.now(),true);
  const locked=entries.filter(e=>e.lockCap!=null).length;
  const runners=entries.filter(e=>e.runnerMultiple!=null).length;
  const reasons:Record<string,number>={};for(const e of entries)for(const reason of e.reasons)reasons[reason]=(reasons[reason]??0)+1;
  const coverage={safetyAttempted:Number(!!retry),locked,unlocked:entries.length-locked,runners,runnerTotal:entries[0]?.runnerTotal??null,capReached:runners>=RUNNER_LIMIT||locked-runners>=OTHER_LIMIT||entries.length-locked>=OTHER_LIMIT,reasons};
  const ready=entries.filter(e=>e.ready).map(({name,imageUrl,runnerTotal,...e})=>e);
  if(!ready.length)return {checked:entries.length,surfaced:0,safetyRefresh,...coverageRefresh,...coverage};
  // Recheck quote, prior alert and atomically claim a rolling 24h slot.
  const inserted=asRows(await db.execute(sql`
    WITH eligible AS MATERIALIZED (
    SELECT t.mint,t.mcap_at,t.last_mcap_usd,e

    FROM jsonb_array_elements(${JSON.stringify(ready)}::jsonb) AS e JOIN tokens t ON t.mint=e->>'mint'
    WHERE t.xmin::text=e->>'revision' AND t.mcap_at BETWEEN now()-interval '5 minutes' AND now()
      AND floor(extract(epoch from t.mcap_at)*1000)=(e->>'at')::bigint AND t.last_mcap_usd=(e->>'mc')::float8
      AND t.last_liq_usd=(e->>'liq')::float8 AND t.confidence=(e->>'conf')::int AND t.confidence_pending IS NULL
      AND t.status IN ('candidate','watching') AND t.price_at=t.mcap_at AND t.market_receipt->>'pool'=e->>'pool'
      AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint
        AND q.observed_at BETWEEN t.mcap_at-interval '15 minutes' AND t.mcap_at)
      AND t.last_mcap_usd BETWEEN 11000 AND 15000000
      AND EXISTS(SELECT 1 FROM market_cache rc WHERE rc.cache_key='rug:v4:'||t.mint
        AND rc.fetched_at BETWEEN now()-interval '1 hour' AND now()
        AND floor(extract(epoch from rc.fetched_at)*1000)=(e->>'safetyAt')::bigint)
      AND NOT EXISTS(SELECT 1 FROM keel_entry_signals_v1 s WHERE s.mint=t.mint AND
        (s.quote_at=t.mcap_at OR s.surfaced_at>now()-interval '24 hours'))
      AND (SELECT floor(extract(epoch FROM max(s.surfaced_at))*1000)::bigint FROM keel_entry_signals_v1 s WHERE s.mint=t.mint)
        IS NOT DISTINCT FROM (e->>'previousAt')::bigint
    ), claimed AS (
      INSERT INTO keel_entry_signal_guard(mint,last_surface_at)
      SELECT mint,now() FROM eligible ORDER BY mint
      ON CONFLICT(mint) DO UPDATE SET last_surface_at=excluded.last_surface_at
        WHERE keel_entry_signal_guard.last_surface_at<=excluded.last_surface_at-interval '24 hours'
      RETURNING mint
    )
    INSERT INTO keel_entry_signals_v1(mint,session_day,surfaced_at,quote_at,surfaced_mc,score,evidence)
    SELECT q.mint,(now() AT TIME ZONE 'Asia/Kolkata')::date,now(),q.mcap_at,q.last_mcap_usd,(q.e->>'score')::int,q.e-'revision'
    FROM eligible q JOIN claimed c USING(mint)
    ON CONFLICT (mint,session_day) DO NOTHING RETURNING mint`));
  return {checked:entries.length,surfaced:inserted.length,safetyRefresh,...coverageRefresh,...coverage};
}
export type Signal={at:number;entry:EntryView;followup:{at:number;mc:number}|null};
export async function inbox(db:AppDb,mint?:string){
  const rows=asRows<{surfaced_at:unknown;evidence:Entry;name:string|null;image_url:string|null;symbol:string|null;market_receipt:unknown;mcap_at:unknown;last_mcap_usd:number|null}>(await db.execute(sql`
    SELECT s.surfaced_at,s.evidence,t.symbol,t.name,t.image_url,t.market_receipt,t.mcap_at,t.last_mcap_usd FROM keel_entry_signals_v1 s LEFT JOIN tokens t USING(mint)
    WHERE ${mint?sql`s.mint=${mint}`:sql`s.surfaced_at>=now()-interval '7 days'`} AND s.surfaced_at<=now() ORDER BY s.surfaced_at DESC,s.mint LIMIT ${mint?10:100}`));
  return rows.map(r=>{const receipt=asJson<MarketReceipt>(r.market_receipt),mc=trueMarketCap(receipt),ts=at(r.mcap_at);
    const followup=receipt&&validMarketReceipt(receipt,r.evidence.mint,Date.now(),7*86400000)&&mc!=null&&mc===r.last_mcap_usd&&ts===receipt.observedAt&&ts>at(r.surfaced_at)?{at:ts,mc}:null;
    return {at:at(r.surfaced_at),followup,entry:{...r.evidence,symbol:blankToNull(r.symbol)??r.evidence.symbol,name:blankToNull(r.name),imageUrl:httpsUrl(r.image_url)}}});
}
