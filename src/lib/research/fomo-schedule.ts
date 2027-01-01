import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
import {fomoCap} from "@/lib/fomo/admission";

export const FOMO_BATCH=4;
// Ten sessions/day at the default 40-call quota, rather than 40 cold-start auth requests.
// Pacing is a ceiling, not an assertion that the upstream service grants a quota.
export function pacedAllowance(cap:number,now=Date.now()){
  const windows=Math.ceil(cap/FOMO_BATCH);
  if(windows<=0)return 0;
  const elapsed=((now%86_400_000)+86_400_000)%86_400_000;
  return Math.min(cap,(Math.floor(elapsed*windows/86_400_000)+1)*FOMO_BATCH);
}

const schedule=sql`WITH events AS (
 SELECT mint,first_locked_at at,'lock' kind,first_entry_mcap_usd mc FROM conf80_lock_ledger
 UNION ALL SELECT mint,surfaced_at,'signal',surfaced_mc FROM keel_entry_signals_v1
 UNION ALL SELECT mint,entry_at,'pro',entry_mcap FROM pro_suggested_alerts
), target AS (
 SELECT mint,max(at) FILTER(WHERE kind='lock') locked_at,max(at) FILTER(WHERE kind='signal') signal_at,
 max(at) FILTER(WHERE kind='pro') pro_at,max(at) event_at
 FROM events WHERE at<=now() GROUP BY mint
), cohort AS (
 SELECT coalesce(tg.mint,w.mint) mint,tg.locked_at,tg.signal_at,tg.pro_at,tg.event_at,
 w.enrolled_at,w.last_success_at,w.last_attempt_at,w.thesis_count,w.status,
 t.symbol,t.name,t.image_url,t.last_mcap_usd,
 CASE WHEN tg.signal_at>now()-interval '48 hours' THEN 'signal'
 WHEN greatest(tg.locked_at,tg.pro_at)>now()-interval '24 hours'
   OR (tg.event_at IS NOT NULL AND t.price_at BETWEEN now()-interval '6 hours' AND now()
   AND t.last_mcap_usd BETWEEN 11000 AND 15000000) THEN 'active'
 WHEN tg.event_at IS NOT NULL THEN 'archive' ELSE 'research' END lane
 FROM target tg FULL JOIN keel_research_watch w USING(mint)
 LEFT JOIN tokens t ON t.mint=coalesce(tg.mint,w.mint)
 WHERE tg.event_at IS NOT NULL OR w.enrolled_at>=now()-interval '10 days'
), cadence AS (
 SELECT *,CASE lane WHEN 'signal' THEN interval '6 hours' WHEN 'active' THEN interval '24 hours'
   WHEN 'archive' THEN interval '7 days' ELSE interval '7 days' END refresh_interval
 FROM cohort
), scheduled AS (
 SELECT *,CASE WHEN last_success_at IS NULL OR last_success_at<event_at
 THEN coalesce(event_at,enrolled_at) ELSE last_success_at+refresh_interval END due_at
 FROM cadence
)`;

type Candidate={mint:string;lane:"signal"|"active"|"archive"|"research"};
export async function selectFomoCandidates(db:AppDb,slots:number,offset=0){
 const limit=Math.max(0,Math.min(FOMO_BATCH,Math.floor(slots)));
 if(!limit)return [];
 const rows=asRows<Candidate>(await db.execute(sql`${schedule}, due AS (
 SELECT mint,lane,row_number() OVER(PARTITION BY lane ORDER BY
   (last_success_at IS NOT NULL AND last_success_at>=coalesce(event_at,enrolled_at)) ASC,
   last_attempt_at ASC NULLS FIRST,due_at ASC,mint) rn
 FROM scheduled WHERE due_at<=now() AND (last_attempt_at IS NULL OR last_attempt_at<=now()-interval '30 minutes')
 ) SELECT mint,lane FROM due WHERE rn<=${limit} ORDER BY lane,rn`));
 const pattern=["signal","active","active","archive"] as const;
 const chosen:Candidate[]=[];
 for(let i=0;i<limit;i++){
   const preferred=pattern[(offset+i)%pattern.length];
   const available=rows.filter(r=>!chosen.some(c=>c.mint===r.mint));
   const next=[preferred,"signal","active","archive","research"].map(l=>available.find(r=>r.lane===l)).find(Boolean);
   if(!next)break;
   chosen.push(next);
 }
 return chosen.map(({mint})=>({mint}));
}

// Historical locks and surfaced tokens are eligible directly from immutable ledgers.
// Enroll only the claimed mint: no thousands of retroactive AI/quote jobs.
export async function enrollFomoCandidate(db:AppDb,mint:string){
 await db.execute(sql`INSERT INTO keel_research_watch(mint,reference_at,reference_mc,reference_confidence,reference_source,first_lock_present)
 SELECT x.mint,x.at,x.mc,NULL,'FOMO queue: '||x.kind,EXISTS(SELECT 1 FROM conf80_lock_ledger WHERE mint=x.mint)
 FROM (SELECT mint,first_locked_at at,first_entry_mcap_usd mc,'First lock' kind,0 priority FROM conf80_lock_ledger WHERE mint=${mint}
 UNION ALL SELECT mint,surfaced_at,surfaced_mc,'Entry signal',1 FROM keel_entry_signals_v1 WHERE mint=${mint}
 UNION ALL SELECT mint,entry_at,entry_mcap,'PRO alert',2 FROM pro_suggested_alerts WHERE mint=${mint}) x
 WHERE x.at<=now() ORDER BY priority,x.at LIMIT 1 ON CONFLICT DO NOTHING`);
}

export async function readFomoCoverage(db:AppDb){
 const lanes=asRows<{lane:string;total:number;checked:number;with_theses:number;fresh:number;due:number;never:number;empty:number;last_success:string|null}>(await db.execute(sql`${schedule}
 SELECT lane,count(*)::int total,count(last_success_at)::int checked,count(*) FILTER(WHERE thesis_count>0)::int with_theses,
 count(*) FILTER(WHERE last_success_at IS NOT NULL AND due_at>now())::int fresh,
 count(*) FILTER(WHERE due_at<=now())::int due,count(*) FILTER(WHERE last_success_at IS NULL)::int never,
 count(*) FILTER(WHERE last_success_at IS NOT NULL AND thesis_count=0)::int empty,max(last_success_at)::text last_success
 FROM scheduled WHERE event_at IS NOT NULL GROUP BY lane ORDER BY lane`));
 const receipts=asRows<{mint:string;symbol:string|null;name:string|null;image_url:string|null;lane:string;status:string|null;last_success_at:string|null;thesis_count:number|null;due_at:string}>(await db.execute(sql`${schedule}
 SELECT mint,symbol,name,image_url,lane,status,last_success_at::text,thesis_count,due_at::text
 FROM scheduled WHERE event_at IS NOT NULL AND (lane='signal' OR last_attempt_at>now()-interval '1 day')
 ORDER BY (lane='signal') DESC,last_attempt_at DESC NULLS LAST,due_at,mint LIMIT 50`));
 const [quota]=asRows<{admitted:number;auth:number;attempts:number}>(await db.execute(sql`SELECT
 coalesce((SELECT admitted FROM fomo_daily_admissions WHERE kind='fomo' AND day_utc=(now() AT TIME ZONE 'UTC')::date),0)::int admitted,
 coalesce((SELECT admitted FROM fomo_daily_admissions WHERE kind='fomo_privy' AND day_utc=(now() AT TIME ZONE 'UTC')::date),0)::int auth,
 (SELECT count(*) FROM keel_research_fomo_runs WHERE attempted_at>now()-interval '24 hours')::int attempts`));
 return {lanes,receipts,quota,cap:fomoCap("fomo"),authCap:fomoCap("fomo_privy"),
 enabled:process.env.FOMO_COLLECTION_ENABLED==="1"&&process.env.FOMO_PROVIDER_ENABLED==="1",
 configured:!!process.env.FOMO_PRIVY_REFRESH_TOKEN?.trim()};
}
