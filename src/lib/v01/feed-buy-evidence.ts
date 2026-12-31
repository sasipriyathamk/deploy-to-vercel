import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asJson,asNumber,asRows} from "@/lib/db/rows";
import {LEGACY_BUY_LOOKBACK_DAYS,LEGACY_BUY_RECEIPT_CAP} from "@/lib/ui/legacy-feed-scope";
export type LegacyBuyerScope={days:number;cap:number;asOf:number;available:boolean;sampleN:number|null;capped:boolean};
export type LegacyFeedBuyer={wallet:string;label:string;at:number|null;sol:number|null};
/** Display-only one batch. Never used by internal Strong capture. */
export async function loadRecentSelectedBuyerLabels(db:AppDb,mints:readonly string[],asOf:number){
 const scope=(available:boolean,sampleN:number|null,capped:boolean):LegacyBuyerScope=>({days:LEGACY_BUY_LOOKBACK_DAYS,cap:LEGACY_BUY_RECEIPT_CAP,asOf,available,sampleN,capped});
 const out=new Map<string,{rows:LegacyFeedBuyer[];scope:LegacyBuyerScope}>();const unique=[...new Set(mints)];if(!unique.length)return out;if(unique.length>224)throw Error("Legacy public buyer sample exceeds 224 mints");
 const from=new Date(asOf-LEGACY_BUY_LOOKBACK_DAYS*86400000).toISOString(),to=new Date(asOf).toISOString();
 try{const result=asRows<{mint:string;buyers:unknown;sample_n:unknown;capped:boolean}>(await db.execute(sql`
 WITH requested(mint) AS (VALUES ${sql.join(unique.map(m=>sql`(${m}::text)`),sql`,`)}) SELECT requested.mint,a.buyers,a.sample_n,a.capped FROM requested LEFT JOIN LATERAL (
 WITH recent AS MATERIALIZED (SELECT r.signature,r.wallet,sw.label,r.block_time,r.ingested_at FROM public.raw_events r JOIN pipzo.selected_wallets sw ON sw.address=r.wallet AND sw.enabled=true WHERE r.mint=requested.mint AND r.side='buy' AND r.err=false AND r.ingested_at BETWEEN ${from}::timestamptz AND ${to}::timestamptz AND r.block_time BETWEEN ${from}::timestamptz AND ${to}::timestamptz AND r.block_time<=r.ingested_at AND (r.research_parsed_at IS NULL OR r.research_parsed_at<=${to}::timestamptz) ORDER BY r.ingested_at DESC,r.signature LIMIT ${LEGACY_BUY_RECEIPT_CAP+1}), sample AS MATERIALIZED (SELECT * FROM recent ORDER BY ingested_at DESC,signature LIMIT ${LEGACY_BUY_RECEIPT_CAP}), grouped AS (SELECT wallet,label,min(block_time) AS first_at FROM sample GROUP BY wallet,label)
 SELECT jsonb_agg(jsonb_build_object('wallet',wallet,'label',label,'at',extract(epoch FROM first_at)*1000,'sol',null) ORDER BY first_at,wallet) AS buyers,(SELECT count(*)::int FROM sample) AS sample_n,(SELECT count(*)>${LEGACY_BUY_RECEIPT_CAP} FROM recent) AS capped FROM grouped) a ON true LIMIT ${unique.length}`));for(const r of result){const n=asNumber(r.sample_n),raw=asJson<LegacyFeedBuyer[]>(r.buyers);out.set(r.mint,{rows:Array.isArray(raw)?raw:[],scope:scope(n!==null,n,r.capped===true)});}}catch{/* Missing optional display receipt evidence is unavailable. */}
 for(const mint of unique)if(!out.has(mint))out.set(mint,{rows:[],scope:scope(false,null,false)});return out;
}
