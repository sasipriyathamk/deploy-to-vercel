import { sql, type SQL } from "drizzle-orm";
/** Database-time monotone guard. Equal-time conflicting receipts never advance state;
 * exact identical receipts may only be used with an independent row revision guard. */
export function canonicalMarketClockFence(args:{receipt:SQL;priceAt:SQL;mcapAt:SQL;incomingReceipt:SQL;incomingAt:SQL;allowIdentical?:boolean}):SQL {
 const {receipt,priceAt,mcapAt,incomingReceipt,incomingAt}=args;
 const prior=sql`(CASE WHEN jsonb_typeof(${receipt}->'observedAt')='number' THEN (${receipt}->>'observedAt')::numeric END)`;
 const next=sql`(extract(epoch from ${incomingAt})*1000)`,now=sql`clock_timestamp()`;
 const equal=args.allowIdentical?sql`OR (${prior}=${next} AND ${receipt}=${incomingReceipt})`:sql``;
 return sql`(${incomingAt} IS NOT NULL AND ${incomingAt}>timestamptz 'epoch' AND ${incomingAt}<=${now}
   AND (${prior} IS NULL OR ${prior}<=0 OR ${prior}>extract(epoch from ${now})*1000 OR ${prior}<${next} ${equal})
   AND (${priceAt} IS NULL OR ${priceAt}<=timestamptz 'epoch' OR ${priceAt}>${now} OR ${priceAt}<=${incomingAt})
   AND (${mcapAt} IS NULL OR ${mcapAt}<=timestamptz 'epoch' OR ${mcapAt}>${now} OR ${mcapAt}<=${incomingAt}))`;
}
