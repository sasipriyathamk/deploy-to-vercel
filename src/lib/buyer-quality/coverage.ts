import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { buyerQuality } from "./score";
import { followQuality, type QualityLock, type QualityReceipt } from "./study";
import { rollingStudy } from "./worker";

type Row = {
  mint: string;
  symbol: string | null;
  snapshot: { lock: QualityLock; momentum: number | null; score: number | null;
    reason: string | null; evidence: QualityReceipt[] };
  receipts: QualityReceipt[] | null;
  now_ms: number;
};

export async function studyCoverage(db: AppDb, original: boolean) {
  // One bounded read using bq_receipts_lookup. Both windows use the server
  // clock, and a later upload cannot improve an earlier checkpoint.
  const rows = asRows<Row>(await db.execute(sql`
    WITH recent AS MATERIALIZED (
      SELECT mint,snapshot,(snapshot->'lock'->>'at')::float8 AS at_ms
      FROM bq_frozen WHERE revision=${original ? "bq-v1" : rollingStudy}
      ORDER BY at_ms DESC,mint LIMIT 200
    )
    SELECT f.mint,t.symbol,f.snapshot,(extract(epoch from now())*1000)::float8 now_ms,
      (SELECT jsonb_agg(r.evidence || jsonb_build_object('receivedAt',extract(epoch from r.received_at)*1000))
       FROM bq_receipts r WHERE r.mint=f.mint
       AND r.received_at BETWEEN to_timestamp(f.at_ms/1000)-interval '50 minutes'
         AND LEAST(now(),to_timestamp(f.at_ms/1000)+interval '60 minutes')) receipts
    FROM recent f LEFT JOIN tokens t ON f.mint=t.mint ORDER BY f.at_ms DESC,f.mint
  `));
  return rows.map(({mint,symbol,snapshot,receipts,now_ms})=>{
    const {lock,score,momentum,reason,evidence} = snapshot;
    const quality = buyerQuality(evidence,lock.at,15);
    const gap = reason === "missing" ? "No timely rank" : reason === "stale" ? "Rank older than 15m"
      : reason === "conflict" ? "Conflicting readings" : !quality?.prior ? "No 30m baseline"
      : quality.factors.filter(f=>f.points==null).map(f=>f.label).join(", ");
    return {mint,symbol,score,momentum,at:lock.at,mc:lock.marketCap,gap,
      checkpoints:followQuality(lock,receipts??[],now_ms)};
  });
}
