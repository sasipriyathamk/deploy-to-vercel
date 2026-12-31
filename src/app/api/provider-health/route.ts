import {getDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
import {sql} from "drizzle-orm";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const preferredRegion="sin1";
/** Read-only, bounded receipt evidence, never a key test or free-tier assertion. */
export async function GET(){
 try{
 const db=await getDb();
 const rows=asRows(await db.execute(sql`WITH names(provider) AS (
 VALUES ('rpc'),('wf_helius'),('dexscreener'),('jupiter_lite'),('jupiter'),('geckoterminal'),
 ('coingecko'),('birdeye'),('rugcheck'),('gmgn'),('wf_gmgn'),('fomo'),('fomo_privy'),('pumpfomo'),
 ('monid-free'),('monid-paid'),('exa'),('tavily'),('gmgn-capture'),('gmgn-agent')
 ) SELECT n.provider,s.backoff_until,
  a.admitted AS admitted_utc_today, r.latest_at,r.sample_count,r.sample_ok,r.sample_error,
  CASE WHEN s.backoff_until>now() THEN 'cooldown'
       WHEN r.sample_count=0 THEN 'unknown'
       WHEN r.sample_error>0 THEN 'errors_observed'
       ELSE 'receipts_ok' END AS status
 FROM names n LEFT JOIN provider_slots s USING(provider)
 LEFT JOIN provider_daily_admissions a ON a.provider=n.provider AND a.day_utc=(now() AT TIME ZONE 'UTC')::date
 CROSS JOIN LATERAL(SELECT max(created_at) AS latest_at,count(*)::int AS sample_count,
   count(*) FILTER(WHERE status>=200 AND status<300)::int AS sample_ok,
   count(*) FILTER(WHERE status IS NULL OR status<200 OR status>=300)::int AS sample_error
   FROM (SELECT created_at,status FROM provider_calls p WHERE p.provider=n.provider AND p.created_at>=now()-interval '1 hour'
   ORDER BY created_at DESC LIMIT 1000) sample) r ORDER BY n.provider`));
 return Response.json({source:"stored provider receipts; one hour, latest 1000 per provider",dataCoverage:"bounded, no receipt means unknown; not live API/key check",observedAt:new Date().toISOString(),items:rows},{headers:{"Cache-Control":"no-store"}});
 }catch{return Response.json({error:"Receipt evidence unavailable",status:"unknown"},{status:503,headers:{"Cache-Control":"no-store"}});}
}
