import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { previewStudy } from "./study";
import { prospectiveRevision } from "./prospective";

export async function journal(db:AppDb, ids:string[]) {
  if (!ids.length) return;
  await db.execute(sql`INSERT INTO bq_receipts(event_id,mint,evidence)
    SELECT id,mint,jsonb_build_object('id',id::text,'source','live','mint',mint,
      'at',extract(epoch from observed_at)*1000,'momentum',momentum,
      'holders',holder_count,'smart',smart_degen_count,'buy',buy_pressure,
      'swaps',metrics->'swaps1h','bots',metrics->'botDegenRate',
      'bundlers',bundler_rate,'top10',top10_rate)
    FROM token_score_history WHERE source='rank' AND id IN
      (SELECT value::bigint FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`INSERT INTO bq_research_receipts(event_id,mint,source,observed_at,evidence)
    SELECT id,mint,source,observed_at,jsonb_build_object('momentum',momentum,'holders',holder_count,
      'smart',smart_degen_count,'buy',buy_pressure,'swaps',metrics->'swaps1h','bots',metrics->'botDegenRate',
      'bundlers',bundler_rate,'top10',top10_rate,'providerMetrics',metrics)
    FROM token_score_history WHERE source IN ('rank','info','watch')
      AND observed_at<=clock_timestamp()
      AND id IN (SELECT value::bigint FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      AND EXISTS (SELECT 1 FROM bq_cohorts c LEFT JOIN conf80_lock_ledger l ON l.mint=token_score_history.mint
        WHERE (c.revision='bq-research-v3' AND clock_timestamp() BETWEEN c.started_at AND c.started_at+interval '17 days'
        AND ((l.mint IS NULL AND clock_timestamp()<c.started_at+interval '10 days')
          OR (l.first_locked_at>=c.started_at AND l.first_locked_at<c.started_at+interval '10 days'
            AND l.first_entry_mcap_usd BETWEEN 11000 AND 600000
            AND clock_timestamp()<l.first_locked_at+interval '2 hours')))
        OR (c.revision=${prospectiveRevision} AND clock_timestamp()>=c.started_at
          AND (l.mint IS NULL OR (l.first_locked_at>=c.started_at
            AND clock_timestamp()<=l.first_locked_at+interval '3 seconds'))))
    ON CONFLICT DO NOTHING`);
}

export const rollingStudy = "bq-rolling-v2";

export async function enroll(db:AppDb,revision:string) {
  if (!revision.trim()) throw Error("Study revision required");
  return db.transaction(async tx=>{
    await tx.execute(sql`INSERT INTO bq_cohorts(revision) VALUES (${revision}) ON CONFLICT DO NOTHING`);
    const [cohort]=asRows<{start:string}>(await tx.execute(sql`
      SELECT extract(epoch from started_at)*1000 AS start FROM bq_cohorts
      WHERE revision=${revision} FOR UPDATE SKIP LOCKED`));
    if (!cohort) return 0;
    // Keep the original capped experiment reproducible. New first locks continue
    // enrolling after the historical 200, under a separate revision.
    const rolling = revision === rollingStudy;
    const count = rolling ? {n:0} : asRows<{n:number}>(await tx.execute(sql`
      SELECT count(*)::int n FROM bq_frozen WHERE revision=${revision}`))[0];
    if(count.n>=200) return 0;
    const rows=asRows<{item:Parameters<typeof previewStudy>[1][number]; ranks:Parameters<typeof previewStudy>[2]}>(await tx.execute(sql`
      SELECT jsonb_build_object('at',extract(epoch from locked_at)*1000,'mint',l.mint,
        'id',l.mint,'marketCap',entry_mcap_usd,'confidence',entry_confidence,
        'source','live','live',true,'relock',false) item,
        (SELECT jsonb_agg(evidence || jsonb_build_object('receivedAt',extract(epoch from received_at)*1000))
         FROM bq_receipts r WHERE r.mint=l.mint AND received_at BETWEEN locked_at-interval '50 minutes' AND locked_at) ranks
      FROM conf80_locks l WHERE locked_at >= (SELECT started_at FROM bq_cohorts WHERE revision=${revision})
        AND locked_at <= now() AND relock=false AND entry_mcap_usd BETWEEN ${rolling ? 11000 : 5000} AND 600000
        AND NOT EXISTS(SELECT FROM bq_frozen f WHERE f.revision=${revision} AND f.mint=l.mint)
      ORDER BY locked_at,l.mint LIMIT ${Math.min(50,200-count.n)}`));
    const result=previewStudy({revision,start:Number(cohort.start),source:"live"},
      rows.map(r=>r.item),rows.flatMap(r=>r.ranks??[]));
    if(result.locks.length) await tx.execute(sql`
      INSERT INTO bq_frozen(revision,mint,snapshot)
      SELECT ${revision},value->'lock'->>'mint',value FROM jsonb_array_elements(${JSON.stringify(result.locks)}::jsonb)
      ON CONFLICT DO NOTHING`);
    return result.locks.length;
  });
}

