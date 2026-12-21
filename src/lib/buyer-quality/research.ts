import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { buyerQuality, type RankReading } from "./score";
export const researchRevision="bq-research-v3";
export const horizons=[5,15,30,60,360,1440,4320,10080];
export const baselines=[5,10,15,30];
export const sources=["rank","info","watch"] as const;
export async function enrollResearch(db:AppDb) {
  await db.execute(sql`INSERT INTO bq_cohorts(revision) VALUES (${researchRevision}) ON CONFLICT DO NOTHING`);
  const rows=asRows<{mint:string}>(await db.execute(sql`
    INSERT INTO bq_research_locks(mint,locked_at,entry_mc,entry_price,entry_liq,confidence,first_seen_at,wallet_buys,wallet_sells,unique_buyers,sol_buy,sol_sell)
    SELECT l.mint,l.first_locked_at,l.first_entry_mcap_usd,l.first_entry_price_usd,l.first_liq_usd,l.first_confidence,l.first_seen_at,w.wallet_buys,w.wallet_sells,w.unique_buyers,w.sol_buy,w.sol_sell
    FROM conf80_lock_ledger l JOIN bq_cohorts c ON c.revision=${researchRevision}
    LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE side='buy')::int wallet_buys,
      count(*) FILTER(WHERE side='sell')::int wallet_sells,count(DISTINCT wallet) FILTER(WHERE side='buy')::int unique_buyers,
      sum(abs(sol_delta)) FILTER(WHERE side='buy') sol_buy,sum(abs(sol_delta)) FILTER(WHERE side='sell') sol_sell
      FROM raw_events WHERE mint=l.mint AND NOT err AND research_parsed_at<=l.first_locked_at
        AND block_time BETWEEN l.first_locked_at-interval '60 minutes' AND research_parsed_at) w ON true
    WHERE l.first_locked_at>=c.started_at AND l.first_locked_at<c.started_at+interval '10 days'
      AND l.first_locked_at<=clock_timestamp() AND l.first_entry_mcap_usd BETWEEN 11000 AND 600000
      AND NOT EXISTS(SELECT 1 FROM bq_research_locks r WHERE r.mint=l.mint)
    ORDER BY l.first_locked_at LIMIT 100 ON CONFLICT DO NOTHING RETURNING mint`));
  return rows.length;
}
type Receipt=RankReading & {source:string;received:number};
type Quote={at:number;received:number;mc:number;price:number;source:string};
export function sourceCoverage(receipts:Receipt[],at:number) {
  return sources.map(source=>{
    const rows=receipts.filter(r=>r.source===source&&r.at<=r.received&&r.received<=at).sort((a,b)=>b.at-a.at);
    const current=rows[0], fresh=!!current&&at-current.at<=15*60000;
    const windows=baselines.map(m=>fresh&&rows.some(r=>r.at<current.at&&Math.abs(current.at-r.at-m*60000)<=(m===5?2:m===10?3:5)*60000));
    const quality=fresh?buyerQuality(rows,at,15):null;
    return {source,fresh,windows,fields:quality?.coverage??0,score:quality?.score??null,
      reason: !current?"No timely receipt":!fresh?"Stale receipt":!quality?.prior?"No same-source 30m baseline":quality.coverage<6?"Incomplete or invalid factor inputs":"Complete"};
  });
}
export function outcome(quotes:Quote[],locked:number,minutes:number,now:number,entry:number|null){
  const target=locked+minutes*60000;
  const tolerance=minutes<=60?5:minutes<=1440?30:120;
  if(now<target)return {status:"Pending",multiple:null};
  const row=quotes.filter(q=>q.at>=target&&q.at<=target+tolerance*60000&&q.at<=q.received&&q.received<=now&&q.price>0).sort((a,b)=>a.at-b.at)[0];
  return {status:row?"Observed":now<target+tolerance*60000?"Awaiting":"Missing",multiple:row&&entry&&entry>0?row.price/entry:null};
}
type Raw={mint:string;symbol:string|null;at:number;entry_mc:number;entry_price:number|null;receipts:Receipt[];quotes:Quote[];quote_count:number;peak:number|null;low:number|null;wallet_buys:number;wallet_sells:number;unique_buyers:number;sol_buy:number|null;sol_sell:number|null};
export async function researchCoverage(db:AppDb,now=Date.now()){
  const [status]=asRows<{started:string;receipts:number;quotes:number;latest_receipt:string|null;latest_quote:string|null}>(await db.execute(sql`
    SELECT started_at::text started,
      (SELECT count(*)::int FROM bq_research_receipts) receipts,
      (SELECT count(*)::int FROM bq_research_quotes) quotes,
      (SELECT max(received_at)::text FROM bq_research_receipts) latest_receipt,
      (SELECT max(received_at)::text FROM bq_research_quotes) latest_quote
    FROM bq_cohorts WHERE revision=${researchRevision}`));
  const rows=asRows<Raw>(await db.execute(sql`
    SELECT l.mint,t.symbol,extract(epoch from l.locked_at)*1000 AS "at",l.entry_mc,l.entry_price,
      coalesce((SELECT jsonb_agg(r.evidence||jsonb_build_object('source',r.source,'at',extract(epoch from r.observed_at)*1000,'received',extract(epoch from r.received_at)*1000))
        FROM bq_research_receipts r WHERE r.mint=l.mint AND r.observed_at BETWEEN l.locked_at-interval '60 minutes' AND l.locked_at+interval '60 minutes'), '[]'::jsonb) receipts,
      coalesce((SELECT jsonb_agg(jsonb_build_object('price',q.evidence->'price','source',q.source,'at',extract(epoch from q.observed_at)*1000,'received',extract(epoch from q.received_at)*1000))
        FROM unnest(ARRAY[5,15,30,60,360,1440,4320,10080]) h(minutes)
        CROSS JOIN LATERAL (SELECT * FROM bq_research_quotes q WHERE q.mint=l.mint
          AND q.observed_at BETWEEN l.locked_at+make_interval(mins=>h.minutes)
            AND l.locked_at+make_interval(mins=>h.minutes+CASE WHEN h.minutes<=60 THEN 5 WHEN h.minutes<=1440 THEN 30 ELSE 120 END)
          AND q.observed_at<=q.received_at AND q.received_at<=${new Date(now).toISOString()}::timestamptz
          AND jsonb_typeof(q.evidence->'price')='number' AND (q.evidence->>'price')::float8>0
          ORDER BY q.observed_at,q.received_at,q.source LIMIT 1) q), '[]'::jsonb) quotes,
      p.quote_count,p.peak,p.low,
      l.wallet_buys,l.wallet_sells,l.unique_buyers,l.sol_buy,l.sol_sell
    FROM bq_research_locks l LEFT JOIN tokens t USING(mint)
    LEFT JOIN LATERAL (SELECT count(*)::int quote_count,
      max((evidence->>'price')::float8)/nullif(l.entry_price,0) peak,
      min((evidence->>'price')::float8)/nullif(l.entry_price,0) low
      FROM bq_research_quotes WHERE mint=l.mint AND observed_at BETWEEN l.locked_at AND l.locked_at+interval '7 days'
      AND observed_at<=received_at AND received_at<=clock_timestamp()) p ON true
    ORDER BY l.locked_at DESC`));
  return {status,rows:rows.map(r=>{
    const at=Number(r.at),entry=r.entry_price;
    const quotes=r.quotes.filter(q=>q.at<=q.received&&q.received<=now&&q.price>0);

    return {mint:r.mint,symbol:r.symbol,at,entryMc:r.entry_mc,walletBuys:r.wallet_buys,walletSells:r.wallet_sells,uniqueBuyers:r.unique_buyers,solBuy:r.sol_buy,solSell:r.sol_sell,
      entry:sourceCoverage(r.receipts,at),followups:[5,15,30,60].map(m=>({minutes:m,pending:now<at+m*60000,sources:sourceCoverage(r.receipts,at+m*60000)})),
      outcomes:horizons.map(m=>outcome(quotes,at,m,now,entry)),quoteCount:r.quote_count,peak:r.peak,low:r.low};
  })};
}
