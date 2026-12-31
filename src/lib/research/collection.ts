import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows,asNumber,asDate,asJson } from "@/lib/db/rows";
import { CONF80_LOCK_VETO_SQL } from "@/lib/logic/lock-vetoes";
import { refreshResearchTheses } from "@/lib/fomo/theses";
import { ResearchAiSchema } from "./ai-types";
import { QUALITATIVE_REVISION } from "./qualitative";
import type { ResearchEvidence } from "./types";

export function summarizeTheses(items:{text:string}[],authors:number):string {
  if(!items.length)return "No theses returned in retained page.";
  const themes:[string,RegExp][]=[
    ["AI / technology",/\b(ai|agent|artificial intelligence|tech)\b/i],
    ["community / meme",/\b(community|meme|cult|viral)\b/i],
    ["CTO / takeover",/\b(cto|takeover|take over)\b/i],
    ["migration / exchange",/\b(migrat\w*|graduat\w*|pumpswap|raydium|listing)\b/i],
    ["liquidity / supply",/\b(liquidity|burn\w*|supply|bundl\w*)\b/i],
    ["social / promotion",/\b(twitter|telegram|kol|influencer|partnership|announcement)\b/i],
  ];
  const found=themes.map(([label,re])=>({label,n:items.filter(t=>re.test(t.text)).length})).filter(t=>t.n).sort((a,b)=>b.n-a.n);
  return `${items.length} retained thesis records · ${authors} known authors. ${found.length?"Claim themes: "+found.map(t=>t.label+" ("+t.n+")").join(", ")+". ":"No tracked theme keywords. "}Poster claims unverified; publication and receipt differ.`;
}
export const RESEARCH_BATCH=2;
export const RESEARCH_DAILY_LIMIT=40;
export async function enrollResearchWatch(db:AppDb) {
  // Only existing tracked tokens. PRO reference is historical; enrolled_at is the actual receipt.
  await db.execute(sql`INSERT INTO keel_research_watch(mint,reference_at,reference_mc,reference_confidence,reference_source,first_lock_present)
    SELECT t.mint,coalesce(CASE WHEN l.first_entry_mcap_usd>0 THEN l.first_locked_at END,CASE WHEN p.entry_mcap>0 THEN p.entry_at END,t.price_at,t.last_checked_at,t.first_seen_at),
      coalesce(CASE WHEN l.first_entry_mcap_usd>0 THEN l.first_entry_mcap_usd END,CASE WHEN p.entry_mcap>0 THEN p.entry_mcap END,t.last_mcap_usd),CASE WHEN l.first_entry_mcap_usd>0 THEN NULL ELSE coalesce(p.confidence,t.confidence) END,
      CASE WHEN l.first_entry_mcap_usd>0 THEN 'First lock ledger' WHEN p.entry_mcap>0 THEN 'PRO alert' ELSE 'Stored market quote / latest evaluation' END,l.mint IS NOT NULL
    FROM tokens t LEFT JOIN pro_suggested_alerts p ON p.mint=t.mint
    LEFT JOIN conf80_lock_ledger l ON l.mint=t.mint
    WHERE (t.confidence>=85 AND greatest(t.last_checked_at,t.price_at)>now()-interval '1 day'
      OR p.entry_at>now()-interval '1 day'
      OR l.first_locked_at>now()-interval '1 day')
      AND coalesce(p.entry_at,t.last_checked_at,t.price_at,t.first_seen_at)<=now()
      AND coalesce(nullif(l.first_entry_mcap_usd,0),nullif(p.entry_mcap,0),t.last_mcap_usd)>0
      AND NOT EXISTS(SELECT 1 FROM keel_research_watch r WHERE r.mint=t.mint)
    ORDER BY coalesce(l.first_locked_at>now()-interval '1 day',false) DESC, greatest(p.entry_at,t.last_checked_at,t.price_at,l.first_locked_at) DESC NULLS LAST LIMIT 200
    ON CONFLICT DO NOTHING`);
  await captureResearchQuotes(db);
}
export async function captureResearchQuotes(db:AppDb) {
  await db.execute(sql`INSERT INTO keel_research_quotes(mint,observed_at,mc,price,liq,confidence,locked,veto_status)
    SELECT t.mint,t.price_at,t.last_mcap_usd,t.last_price_usd,t.last_liq_usd,t.confidence,l.mint IS NOT NULL,
      CASE WHEN l.mint IS NOT NULL THEN 'locked'
        WHEN t.insider_supply_pct>=30 THEN 'insider supply ≥30% at collection'
        WHEN t.rugcheck_normalised>=70 THEN 'severe RugCheck at collection'
        WHEN t.top10_pct>=50 THEN 'top ten concentration ≥50% at collection'
        WHEN t.last_price_change_h1 < -30 THEN 'late red top at collection'
        WHEN NOT (${sql.raw(CONF80_LOCK_VETO_SQL)}) THEN 'other hard veto at collection'
        ELSE 'no hard veto at collection; other gates may apply' END
    FROM keel_research_watch r JOIN tokens t USING(mint) LEFT JOIN conf80_lock_ledger l USING(mint)
    WHERE r.enrolled_at>=now()-interval '10 days' AND t.price_at>=r.enrolled_at
      AND t.price_at<=now() AND t.last_mcap_usd>0
      AND NOT EXISTS(SELECT 1 FROM keel_research_quotes q WHERE q.mint=t.mint AND q.observed_at=t.price_at)
      AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint AND q.observed_at=t.price_at)
    ON CONFLICT DO NOTHING`);
}

// Reserve at most one existing slot for a new first lock without a post-lock receipt.
// A failed priority request must cool off; older research remains in normal rotation.
export async function selectResearchCandidates(db:AppDb,slots:number) {
  const limit=Math.max(0,Math.min(RESEARCH_BATCH,Math.floor(slots)));
  return asRows<{mint:string}>(await db.execute(sql`WITH due AS MATERIALIZED (
    SELECT r.mint,r.last_attempt_at,r.enrolled_at,r.last_success_at,l.first_locked_at
    FROM keel_research_watch r JOIN tokens t USING(mint)
    LEFT JOIN conf80_lock_ledger l USING(mint)
    WHERE r.enrolled_at>=now()-interval '10 days'
      AND (r.last_attempt_at IS NULL OR r.last_attempt_at<=now()-interval '5 minutes')
  ), priority AS (
    SELECT mint FROM due WHERE first_locked_at BETWEEN now()-interval '1 day' AND now()
      AND (last_success_at IS NULL OR last_success_at<first_locked_at)
      AND (last_attempt_at IS NULL OR last_attempt_at<first_locked_at OR last_attempt_at<=now()-interval '30 minutes')
    ORDER BY first_locked_at,mint LIMIT ${limit>=2?1:0}
  ), rotation AS (
    SELECT mint,last_attempt_at,enrolled_at FROM due
    WHERE mint NOT IN (SELECT mint FROM priority)
    ORDER BY last_attempt_at ASC NULLS FIRST,enrolled_at ASC,mint
    LIMIT greatest(0,${limit}-(SELECT count(*)::int FROM priority))
  )
  SELECT mint FROM (
    SELECT mint,0 lane,NULL::timestamptz last_attempt_at,NULL::timestamptz enrolled_at FROM priority
    UNION ALL SELECT mint,1 lane,last_attempt_at,enrolled_at FROM rotation
  ) picked ORDER BY lane,last_attempt_at ASC NULLS FIRST,enrolled_at ASC,mint`));
}

export async function runResearchCollection(db:AppDb) {
  if(process.env.FOMO_COLLECTION_ENABLED!=="1"||process.env.FOMO_PROVIDER_ENABLED!=="1")return {skipped:"FOMO collection disabled"};
  const deadline=Date.now()+35_000;
  const lease=asRows(await db.execute(sql`INSERT INTO pipeline_runs(route,started_at,finished_at)
    VALUES('unified-research',now(),NULL) ON CONFLICT(route) DO UPDATE SET started_at=now(),finished_at=NULL
    WHERE pipeline_runs.started_at<now()-interval '4 minutes' AND
      (pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at<now()-interval '120 seconds')
    RETURNING route`));
  if(!lease.length)return {skipped:"lease"};
  let fetched=0,failed=0;
  try {
    await enrollResearchWatch(db);
    if(!process.env.FOMO_PRIVY_REFRESH_TOKEN?.trim())return {skipped:"FOMO not configured"};
    const [budget]=asRows<{n:number;paused:boolean}>(await db.execute(sql`SELECT
      count(*)::int n, coalesce(bool_or(status IN ('rate_limited','blocked','auth','unauthorized')
      AND attempted_at>now()-interval '30 minutes'),false) paused
      FROM keel_research_fomo_runs WHERE attempted_at>now()-interval '24 hours'`));
    if(!budget||budget.n==null||!Number.isSafeInteger(Number(budget.n))||Number(budget.n)<0||typeof budget.paused!=="boolean")return {skipped:"budget evidence unavailable"};
    if(budget.paused)return {skipped:"provider cooldown"};
    const slots=Math.min(RESEARCH_BATCH,Math.max(0,RESEARCH_DAILY_LIMIT-Number(budget.n)));
    if(!slots)return {skipped:"daily budget"};
    const rows=await selectResearchCandidates(db,slots);
    for(const {mint} of rows){
      if(Date.now()>=deadline)break;
      // Reserve before contacting upstream, so failed attempts also count.
      const [reservation]=asRows<{attempted_at:string}>(await db.execute(sql`INSERT INTO keel_research_fomo_runs(mint,status)
        VALUES(${mint},'pending') RETURNING attempted_at::text`));
      if(!reservation?.attempted_at)break;
      await db.execute(sql`UPDATE keel_research_watch SET last_attempt_at=now(),status='pending' WHERE mint=${mint}`);
      const result=await refreshResearchTheses(db,mint,deadline).catch(()=>({ok:false as const,reason:"http_error" as const}));
      if(!result.ok){
        failed++;
        await db.execute(sql`UPDATE keel_research_watch SET status=${result.reason} WHERE mint=${mint}`);
        await db.execute(sql`UPDATE keel_research_fomo_runs SET status=${result.reason} WHERE mint=${mint} AND attempted_at=${reservation.attempted_at}::timestamptz`);
        if(["rate_limited","blocked","auth","unauthorized","missing_env"].includes(result.reason))break;
        continue;
      }
      const log=result.log, items=log.items.filter(t=>Number.isFinite(t.at)&&t.at<=log.fetchedAt);
      const authors=new Set(items.map(t=>t.handle).filter(a=>a&&a!=="unknown")).size;
      const newest=items.length?new Date(Math.max(...items.map(t=>t.at))).toISOString():null;
      await db.execute(sql`INSERT INTO keel_research_theses(mint,thesis_id,published_at,evidence)
        SELECT ${mint},x->>'id',to_timestamp((x->>'at')::float8/1000),x
        FROM jsonb_array_elements(${JSON.stringify(items)}::jsonb) x ON CONFLICT DO NOTHING`);
      const note=summarizeTheses(items,authors);
      await db.execute(sql`UPDATE keel_research_watch SET last_success_at=${new Date(log.fetchedAt).toISOString()}::timestamptz,
        status='ok',thesis_count=${items.length},thesis_authors=${authors},thesis_total=${log.total},
        newest_thesis_at=${newest}::timestamptz,research_note=${note} WHERE mint=${mint}`);
      await db.execute(sql`UPDATE keel_research_fomo_runs SET status='ok',fetched_at=${new Date(log.fetchedAt).toISOString()}::timestamptz,
        thesis_count=${items.length},total=${log.total} WHERE mint=${mint} AND attempted_at=${reservation.attempted_at}::timestamptz`);
      fetched++;
    }
    return {fetched,failed,limit:RESEARCH_DAILY_LIMIT};
  } finally {await db.execute(sql`UPDATE pipeline_runs SET finished_at=now() WHERE route='unified-research'`);}
}
const iso=(v:unknown)=>asDate(v)?.toISOString()??null;
export async function readResearchEvidence(db:AppDb,mint?:string):Promise<ResearchEvidence[]> {
  const rows=asRows<Record<string,unknown>>(await db.execute(sql`SELECT r.*,t.symbol,t.image_url,t.last_mcap_usd,t.price_at,
    l.first_locked_at, aa.status ai_status,aa.attempted_at ai_attempt_at, ai.completed_at ai_completed,ai.evidence_as_of ai_as_of,ai.model ai_model,ai.result ai_result,ai.cost_usd ai_cost, d.status deepnets_status,d.updated_at deepnets_at,d.wallet_supply_pct,d.safe_liquidity, j.state capture_state,j.updated_at capture_at,
    (SELECT count(DISTINCT endpoint)::int FROM deepnets_api_attempts WHERE mint=r.mint AND state='ok') deepnets_reports,
    (SELECT max(fetched_at) FROM deepnets_api_attempts WHERE mint=r.mint AND state='ok') deepnets_api_at,
    (SELECT max(q.mc) FROM keel_research_quotes q WHERE q.mint=r.mint) peak_mc,
    (SELECT min(q.mc) FROM keel_research_quotes q WHERE q.mint=r.mint) low_mc,
    (SELECT q.veto_status FROM keel_research_quotes q WHERE q.mint=r.mint ORDER BY q.observed_at DESC LIMIT 1) veto
    FROM keel_research_watch r LEFT JOIN tokens t USING(mint) LEFT JOIN conf80_lock_ledger l USING(mint)
    LEFT JOIN keel_deepnets_reviews d USING(mint) LEFT JOIN deepnets_capture_jobs j USING(mint)
    LEFT JOIN LATERAL(SELECT status,attempted_at FROM keel_research_ai_runs WHERE mint=r.mint AND revision=${QUALITATIVE_REVISION} ORDER BY attempted_at DESC,id DESC LIMIT 1) aa ON true
    LEFT JOIN LATERAL(SELECT completed_at,evidence_as_of,model,result,cost_usd FROM keel_research_ai_runs WHERE mint=r.mint AND revision=${QUALITATIVE_REVISION} AND status='ok' ORDER BY attempted_at DESC,id DESC LIMIT 1) ai ON true
    WHERE ${mint?sql`r.mint=${mint}`:sql`r.enrolled_at>=now()-interval '10 days'`}
    ORDER BY r.enrolled_at DESC,r.mint LIMIT ${mint?1:600}`));
  return rows.map(r=>{const parsed=ResearchAiSchema.safeParse(asJson(r.ai_result));return {ai:{status:typeof r.ai_status==="string"?r.ai_status:"queued",attemptAt:iso(r.ai_attempt_at),generatedAt:iso(r.ai_completed),asOf:iso(r.ai_as_of),model:typeof r.ai_model==="string"?r.ai_model:null,result:parsed.success?parsed.data:null,costUsd:asNumber(r.ai_cost)},mint:String(r.mint),symbol:String(r.symbol??String(r.mint).slice(0,6)),image:typeof r.image_url==="string"?r.image_url:null,
    enrolledAt:iso(r.enrolled_at)!,referenceAt:iso(r.reference_at)!,referenceMc:asNumber(r.reference_mc),referenceConfidence:asNumber(r.reference_confidence),referenceSource:String(r.reference_source),
    locked:!!r.first_locked_at,priceAt:iso(r.price_at),mc:asNumber(r.last_mcap_usd),peak:asNumber(r.peak_mc),low:asNumber(r.low_mc),veto:typeof r.veto==="string"?r.veto:null,
    status:String(r.status),attemptAt:iso(r.last_attempt_at),fomoAt:iso(r.last_success_at),theses:asNumber(r.thesis_count),total:asNumber(r.thesis_total),authors:asNumber(r.thesis_authors),newestThesisAt:iso(r.newest_thesis_at),
    deepnetsStatus:typeof r.deepnets_status==="string"?r.deepnets_status:null,deepnetsAt:iso(r.deepnets_at),deepnetsReports:asNumber(r.deepnets_reports)??0,deepnetsApiAt:iso(r.deepnets_api_at),deepnetsWalletSupply:asNumber(r.wallet_supply_pct),deepnetsSafeLiquidity:typeof r.safe_liquidity==="boolean"?r.safe_liquidity:null,deepnetsCaptureState:typeof r.capture_state==="string"?r.capture_state:null,deepnetsCaptureAt:iso(r.capture_at),note:typeof r.research_note==="string"?r.research_note:null};});
}

