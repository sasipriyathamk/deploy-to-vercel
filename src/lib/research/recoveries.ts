import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows, asDate, asNumber, asJson } from "@/lib/db/rows";

export const RECOVERY_LOCK_LIMIT = 200;
export const RECOVERY_EVENT_LIMIT = 120;
export const HORIZONS = [{minutes:15, grace:5},{minutes:60, grace:10},{minutes:360, grace:30},{minutes:1440, grace:60}] as const;
type Lock = {mint:string; symbol:string|null; locked_at:unknown; entry_mc:unknown; memory:unknown; stage:string|null};
type Event = {mint:string; symbol:string|null; lockedAt:string; entryMc:number; at:string; mc:number; ordinal:number; stage:string|null};
type Quote = {mint:string; event_at:unknown; minutes:number; observed_at:unknown; received_at:unknown; mc:unknown};
export function recoveryEvents(row:Lock,asOf:Date):Event[] {
  const locked=asDate(row.locked_at), entry=asNumber(row.entry_mc);
  if(!locked||entry===null||entry<=0)return [];
  const memory=asJson<{milestones?:unknown}>(row.memory);
  if(!Array.isArray(memory?.milestones))return [];
  const events=new Map<string,number>();
  for(const m of memory.milestones){
    if(!m||m.kind!=="recovery")continue;
    const at=asDate(m.at), mc=asNumber(m.mcapUsd);
    if(!at||at<=locked||at>asOf||mc===null||mc<=0)continue;
    const key=at.toISOString();
    // A repeated timestamp is one event; inconsistent duplicates are excluded.
    if(events.has(key)&&events.get(key)!==mc)events.set(key,0);
    else if(!events.has(key))events.set(key,mc);
  }
  return [...events].filter(([,mc])=>mc>0).sort(([a],[b])=>a.localeCompare(b)).map(([at,mc],i)=>({
    mint:row.mint,symbol:row.symbol,lockedAt:locked.toISOString(),entryMc:entry,at,mc,ordinal:i+1,stage:row.stage
  }));
}
export function checkpoint(event:Event,horizon:typeof HORIZONS[number],quote:Quote|undefined,asOf:Date){
  const target=Date.parse(event.at)+horizon.minutes*60000, end=target+horizon.grace*60000;
  const observed=asDate(quote?.observed_at), received=asDate(quote?.received_at), mc=asNumber(quote?.mc);
  const valid=observed&&received&&mc!==null&&mc>0&&+observed>=target&&+observed<=end&&received>=observed&&+received<=end&&received<=asOf;
  return {minutes:horizon.minutes,status:valid?"observed" as const: +asOf<end?"pending" as const:"missing" as const,
    observedAt:valid?observed.toISOString():null,receivedAt:valid?received.toISOString():null,
    multiple:valid?mc/event.mc:null};
}
export async function readRecoveryStudy(db:AppDb,asOf=new Date()){
  const locks=asRows<Lock>(await db.execute(sql`SELECT c.mint,t.symbol,c.locked_at,c.entry_mcap_usd entry_mc,l.memory,l.stage
    FROM conf80_locks c JOIN tokens t USING(mint) LEFT JOIN token_lifecycle l USING(mint)
    WHERE c.relock IS NOT TRUE AND c.entry_mcap_usd BETWEEN 11000 AND 600000
      AND c.locked_at BETWEEN ${asOf.toISOString()}::timestamptz-interval '7 days' AND ${asOf.toISOString()}::timestamptz
    ORDER BY c.locked_at DESC,c.mint LIMIT ${RECOVERY_LOCK_LIMIT}`));
  const all=locks.flatMap(l=>recoveryEvents(l,asOf));
  const events=all.sort((a,b)=>b.at.localeCompare(a.at)||a.mint.localeCompare(b.mint)).slice(0,RECOVERY_EVENT_LIMIT);
  const quotes=events.length?asRows<Quote>(await db.execute(sql`SELECT e.mint,e.at event_at,h.minutes,q.observed_at,q.received_at,q.mc
    FROM jsonb_to_recordset(${JSON.stringify(events.map(e=>({mint:e.mint,at:e.at})))}::jsonb) e(mint text,at timestamptz)
    CROSS JOIN (VALUES (15,5),(60,10),(360,30),(1440,60)) h(minutes,grace)
    LEFT JOIN LATERAL (
      SELECT observed_at,received_at,mc FROM keel_research_quotes q
      WHERE q.mint=e.mint AND q.observed_at>=e.at+make_interval(mins=>h.minutes)
        AND q.observed_at<=e.at+make_interval(mins=>h.minutes+h.grace)
        AND q.received_at>=q.observed_at AND q.received_at<=least(${asOf.toISOString()}::timestamptz,e.at+make_interval(mins=>h.minutes+h.grace))
        AND q.mc>0 AND q.mc<'Infinity'::float8
        AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine x WHERE x.mint=q.mint AND x.observed_at=q.observed_at)
      ORDER BY q.observed_at LIMIT 1
    ) q ON true`)):[];
  const index=new Map(quotes.map(q=>[q.mint+"|"+asDate(q.event_at)?.toISOString()+"|"+q.minutes,q]));
  const rows=events.map(e=>({...e,checkpoints:HORIZONS.map(h=>checkpoint(e,h,index.get(e.mint+"|"+e.at+"|"+h.minutes),asOf))}));
  return {asOf:asOf.toISOString(),locks:locks.length,lifecycleCount:locks.filter(l=>l.memory!=null).length,
    recoveryTokens:new Set(all.map(e=>e.mint)).size,totalEvents:all.length,rows};
}
