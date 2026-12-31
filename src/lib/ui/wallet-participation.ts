import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asDate,asNumber,asRows} from "@/lib/db/rows";

export const BUY_PAGE_SIZE=20;
export const BUY_RECEIPT_CAP=10_000;
export type WalletHistoryDays=7|30|90;
export function walletHistoryDays(value:unknown):WalletHistoryDays{return value==="7"?7:value==="30"?30:90}
export function walletHistoryPage(value:unknown):number{const n=typeof value==="string"?Number(value):NaN;return Number.isInteger(n)&&n>0?Math.min(n,1000):1}
type HistoryRow={
 wallet:string|null;label:string|null;enabled:boolean|null;role:string|null;buy_tx_count:unknown;first_buy_at:unknown;last_buy_at:unknown;last_ingested_at:unknown;last_parsed_at:unknown;parse_unknown:unknown;max_parse_lag_seconds:unknown;
 sol_delta:unknown;sol_known:unknown;rpc_count:unknown;transfer_count:unknown;fallback_count:unknown;
 sample_n:unknown;truncated:boolean;total_wallets:unknown;total_buy_tx:unknown;intel_subset:unknown;disabled_wallets:unknown;sniper_wallets:unknown;unknown_evidence:unknown;parse_after_cutoff:unknown;parse_clock_unknown:unknown;
 stored_intel:unknown;intel_updated_at:unknown;
};
const integer=(x:unknown)=>asNumber(x)??0;
const date=(x:unknown)=>asDate(x)?.getTime()??null;
export async function loadWalletBuyHistory(db:AppDb,mint:string,days:WalletHistoryDays,page:number,now=Date.now()){
 const to=new Date(now).toISOString(),from=new Date(now-days*86400000).toISOString();
 // Only this mint and retained ingestion window; explicit cap + sentinel. Known event time determines cohort.
 // The signature PK guarantees one retained receipt per signature (not every wallet/mint leg on chain).
 const rows=asRows<HistoryRow>(await db.execute(sql`
 WITH recent AS MATERIALIZED (
   SELECT e.signature,e.wallet,e.block_time,e.ingested_at,e.research_parsed_at,e.err,e.sol_delta,
     CASE WHEN e.raw_json->>'rpc'='true' THEN 'rpc'
          WHEN e.raw_json ? 'tokenTransfers' THEN 'transfer_receipt'
          WHEN e.raw_json ? 'fallback' THEN 'fallback' ELSE 'unknown' END AS evidence,
     w.address IS NOT NULL AS tracked,w.label,w.enabled,w.role
   FROM raw_events e LEFT JOIN wallets w ON w.address=e.wallet
   WHERE e.mint=${mint} AND e.side='buy' AND e.ingested_at BETWEEN ${from}::timestamptz AND ${to}::timestamptz
   ORDER BY e.ingested_at DESC,e.signature LIMIT ${BUY_RECEIPT_CAP+1}
 ), sample AS MATERIALIZED (SELECT * FROM recent ORDER BY ingested_at DESC,signature LIMIT ${BUY_RECEIPT_CAP}),
 valid AS MATERIALIZED (
   SELECT *, CASE WHEN sol_delta > '-Infinity'::float8 AND sol_delta < 'Infinity'::float8 THEN sol_delta END AS finite_sol
   FROM sample WHERE tracked AND err=false AND block_time BETWEEN ${from}::timestamptz AND ${to}::timestamptz AND block_time<=ingested_at AND (research_parsed_at IS NULL OR research_parsed_at<=${to}::timestamptz)
 ), grouped AS MATERIALIZED (
   SELECT wallet,label,enabled,role,count(*)::int AS buy_tx_count,min(block_time) AS first_buy_at,max(block_time) AS last_buy_at,
     max(ingested_at) AS last_ingested_at,max(research_parsed_at) AS last_parsed_at,
     count(*) FILTER(WHERE research_parsed_at IS NULL)::int AS parse_unknown,
     max(extract(epoch FROM research_parsed_at-ingested_at)) FILTER(WHERE research_parsed_at>=ingested_at) AS max_parse_lag_seconds,sum(finite_sol) AS sol_delta,count(finite_sol)::int AS sol_known,
     count(*) FILTER(WHERE evidence='rpc')::int AS rpc_count,count(*) FILTER(WHERE evidence='transfer_receipt')::int AS transfer_count,
     count(*) FILTER(WHERE evidence='fallback')::int AS fallback_count
   FROM valid GROUP BY wallet,label,enabled,role
 ), totals AS (
   SELECT (SELECT count(*) FROM sample)::int AS sample_n,(SELECT count(*) FROM recent)>${BUY_RECEIPT_CAP} AS truncated,
      count(*)::int AS total_wallets,coalesce(sum(buy_tx_count),0)::int AS total_buy_tx,
      count(*) FILTER(WHERE enabled AND role IS DISTINCT FROM 'sniper_source')::int AS intel_subset,
      count(*) FILTER(WHERE enabled=false)::int AS disabled_wallets,count(*) FILTER(WHERE role='sniper_source')::int AS sniper_wallets,
      (SELECT count(*) FROM sample WHERE tracked=false OR err IS NULL OR (err=false AND (block_time IS NULL OR block_time<${from}::timestamptz OR block_time>${to}::timestamptz OR block_time>ingested_at OR research_parsed_at>${to}::timestamptz)))::int AS unknown_evidence,
      (SELECT count(*) FROM sample WHERE research_parsed_at>${to}::timestamptz)::int AS parse_after_cutoff,
      (SELECT count(*) FROM valid WHERE research_parsed_at IS NULL)::int AS parse_clock_unknown
   FROM grouped
 ), page_rows AS (SELECT * FROM grouped ORDER BY first_buy_at,wallet LIMIT ${BUY_PAGE_SIZE} OFFSET ${(page-1)*BUY_PAGE_SIZE})
 SELECT totals.*,p.*,m.wallet_count AS stored_intel,m.updated_at AS intel_updated_at
 FROM totals LEFT JOIN page_rows p ON true LEFT JOIN multi_intel m ON m.mint=${mint}
 ORDER BY p.first_buy_at,p.wallet LIMIT ${BUY_PAGE_SIZE}`));
 if(!rows.length)throw Error("Wallet history receipt unavailable");
 const r=rows[0]!;
 return {days,page,asOf:now,from:Date.parse(from),sampleN:integer(r.sample_n),truncated:r.truncated===true,totalWallets:integer(r.total_wallets),totalBuyTx:integer(r.total_buy_tx),
  intelSubset:integer(r.intel_subset),disabledWallets:integer(r.disabled_wallets),sniperWallets:integer(r.sniper_wallets),unknownEvidence:integer(r.unknown_evidence),parseAfterCutoff:integer(r.parse_after_cutoff),parseClockUnknown:integer(r.parse_clock_unknown),
  storedIntel:asNumber(r.stored_intel),intelUpdatedAt:date(r.intel_updated_at),
  rows:rows.filter(x=>x.wallet!==null).map(x=>({wallet:x.wallet!,label:x.label||x.wallet!.slice(0,4),enabled:x.enabled,role:x.role,buyTxCount:integer(x.buy_tx_count),firstBuyAt:date(x.first_buy_at),lastBuyAt:date(x.last_buy_at),lastIngestedAt:date(x.last_ingested_at),lastParsedAt:date(x.last_parsed_at),parseUnknown:integer(x.parse_unknown),maxParseLagSeconds:asNumber(x.max_parse_lag_seconds),solDelta:asNumber(x.sol_delta),solKnown:integer(x.sol_known),rpcCount:integer(x.rpc_count),transferCount:integer(x.transfer_count),fallbackCount:integer(x.fallback_count)}))};
}
export type WalletBuyHistory=Awaited<ReturnType<typeof loadWalletBuyHistory>>;
