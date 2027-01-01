import {sql} from "drizzle-orm";
import {getDb} from "@/lib/db";
import {asRows,asDate,asJson} from "@/lib/db/rows";
import {evaluate} from "../model.mjs";
import {blankToNull,httpsUrl} from "@/lib/logic/metadata";
import Board from "../board";
import "../scores.css";

export const dynamic="force-dynamic";
export const metadata={title:"Scores · Keel"};
const numberOrNull=(x:unknown)=>typeof x==="number" && Number.isFinite(x) ? x : null;
const time=(x:unknown)=>asDate(x)?.getTime()??null;
async function readScores(now:number){
  const db=await getDb();
  const rows=asRows<Record<string,unknown>>(await db.execute(sql`
    WITH recent AS MATERIALIZED (
      SELECT mint,symbol,locked_at,entry_mcap_usd,entry_confidence,entry_liq_usd,
        entry_market_receipt,entry_gmgn_at,entry_safety,entry_momentum,entry_flow,
        holders_unverified,relock
      FROM conf80_locks WHERE locked_at<=${new Date(now).toISOString()}::timestamptz
      ORDER BY locked_at DESC,mint LIMIT 100
    )
    SELECT c.*,t.name,t.image_url,coalesce(nullif(trim(t.symbol),''),c.symbol) AS display_symbol, EXISTS(SELECT 1 FROM conf80_lock_audit_flags f
      WHERE f.mint=c.mint AND f.locked_at=c.locked_at) AS flagged
    FROM recent c LEFT JOIN tokens t USING(mint) ORDER BY c.locked_at DESC,c.mint`));
  return rows.map(r=>({...evaluate({
    mint:String(r.mint),symbol:typeof r.symbol==="string" ? r.symbol : null,
    at:time(r.locked_at),cap:numberOrNull(r.entry_mcap_usd),conf:numberOrNull(r.entry_confidence),
    liq:numberOrNull(r.entry_liq_usd),receipt:asJson(r.entry_market_receipt),
    gmgnAt:time(r.entry_gmgn_at),safety:numberOrNull(r.entry_safety),
    momentum:numberOrNull(r.entry_momentum),flow:numberOrNull(r.entry_flow),
    holdersUnverified:r.holders_unverified,relock:r.relock,flagged:r.flagged
  },now),symbol:blankToNull(typeof r.display_symbol==="string"?r.display_symbol:null),name:blankToNull(typeof r.name==="string"?r.name:null),imageUrl:httpsUrl(r.image_url)}));
}
async function loadSnapshot(){
  const now=Date.now();
  const rows=await readScores(now).catch(()=>null);
  return {rows,now};
}
export default async function Scores(){
  const snapshot=await loadSnapshot();
  return <><a href="/scores" style={{display:"block",margin:"20px auto",width:"94%",maxWidth:1180}}>← Entry signals</a><Board {...snapshot}/></>;
}
