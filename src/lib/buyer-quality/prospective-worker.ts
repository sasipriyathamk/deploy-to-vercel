import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { assessEntry, prospectiveRevision, type Receipt, type Entry } from "./prospective";

// The cron creates v4's start time; neither old frozen rows nor historical receipts are rewritten.
const fallbackRevision="bq-lock-fallback-v4";
export async function enrollProspective(db:AppDb) {
  return db.transaction(async tx=>{
    await tx.execute(sql`INSERT INTO bq_cohorts(revision) VALUES (${prospectiveRevision}),(${fallbackRevision}) ON CONFLICT DO NOTHING`);
    const [cohort]=asRows<{started_at:string}>(await tx.execute(sql`
      SELECT started_at::text FROM bq_cohorts WHERE revision=${prospectiveRevision} FOR UPDATE SKIP LOCKED`));
    if(!cohort)return 0;
    const rows=asRows<{lock:Entry;receipts:Receipt[];fallback_reason:string|null;attempt_reason:string|null}>(await tx.execute(sql`
      SELECT jsonb_build_object('mint',l.mint,'at',extract(epoch from l.first_locked_at)*1000,
        'marketCap',l.first_entry_mcap_usd,'confidence',l.first_confidence) AS lock,
        COALESCE((SELECT jsonb_agg(r.evidence || jsonb_build_object('id',r.event_id::text,'source',r.source,
          'at',extract(epoch from r.observed_at)*1000,'receivedAt',extract(epoch from r.received_at)*1000))
          FROM bq_research_receipts r WHERE r.mint=l.mint
          AND r.observed_at BETWEEN l.first_locked_at-interval '50 minutes' AND l.first_locked_at+interval '3 seconds'
          AND r.received_at BETWEEN ${cohort.started_at}::timestamptz AND l.first_locked_at+interval '3 seconds'
          AND r.observed_at<=r.received_at),'[]'::jsonb)
        || COALESCE((SELECT jsonb_build_array(f.snapshot->'receipt') FROM bq_frozen f
          WHERE f.revision=${fallbackRevision} AND f.mint=l.mint AND jsonb_typeof(f.snapshot->'receipt')='object'),'[]'::jsonb) AS receipts,
        (SELECT g.v FROM gmgn_state g WHERE g.k='bq-prelock-attempt:'||l.mint
          AND g.updated_at BETWEEN ${cohort.started_at}::timestamptz AND l.first_locked_at) attempt_reason,
        (SELECT f.snapshot->>'reason' FROM bq_frozen f WHERE f.revision=${fallbackRevision} AND f.mint=l.mint) fallback_reason
      FROM conf80_lock_ledger l WHERE l.first_locked_at>=${cohort.started_at}::timestamptz
        AND l.first_locked_at<=clock_timestamp()-interval '15 seconds'
        AND NOT EXISTS (SELECT 1 FROM bq_frozen f WHERE f.revision=${prospectiveRevision} AND f.mint=l.mint)
      ORDER BY l.first_locked_at,l.mint LIMIT 50`));
    const snapshots=rows.map(r=>{
      const result=assessEntry(r.lock,r.receipts);
      const reason=result.bqMissReason==="no_timely_receipt"
        ? r.attempt_reason==="timeout"||r.attempt_reason==="source_empty"||r.attempt_reason==="parse_failed"||r.attempt_reason==="provider_error"
          ? r.attempt_reason : r.attempt_reason===null?"no_recorded_pre_lock_attempt":"no_timely_receipt"
        : result.bqMissReason;
      return {...result,bqMissReason:reason,preLockAttempt:r.attempt_reason??"not_recorded",fallbackReason:r.fallback_reason??"not_recorded"};
    });
    if(snapshots.length)await tx.execute(sql`
      INSERT INTO bq_frozen(revision,mint,snapshot)
      SELECT ${prospectiveRevision},value->'lock'->>'mint',value FROM jsonb_array_elements(${JSON.stringify(snapshots)}::jsonb)
      ON CONFLICT DO NOTHING`);
    return snapshots.length;
  });
}

export type ProspectiveRow = ReturnType<typeof assessEntry>;
export async function readProspective(db:AppDb) {
  const [stats]=asRows<{start:string;eligible:number;enrolled:number;strict_numeric:number;complete:number;partial:number;at_lock:number;missing:number;eligible_24h:number;numeric_24h:number}>(await db.execute(sql`
    SELECT c.started_at::text start,
      (SELECT count(*)::int FROM conf80_lock_ledger l WHERE l.first_locked_at>=c.started_at
        AND l.first_locked_at<=clock_timestamp()-interval '15 seconds') eligible,
      (SELECT count(*)::int FROM conf80_lock_ledger l WHERE l.first_locked_at>=c.started_at
        AND l.first_locked_at< c.started_at+interval '24 hours' AND l.first_locked_at<=clock_timestamp()-interval '15 seconds') eligible_24h,
      count(*) FILTER(WHERE jsonb_typeof(f.snapshot->'partialScore')='number' AND
        (f.snapshot->'lock'->>'at')::float8<extract(epoch from c.started_at+interval '24 hours')*1000)::int numeric_24h,
      count(f.mint)::int enrolled,
      count(*) FILTER(WHERE jsonb_typeof(f.snapshot->'partialScore')='number')::int strict_numeric,
      count(*) FILTER(WHERE jsonb_typeof(f.snapshot->'score')='number')::int complete,
      count(*) FILTER(WHERE f.snapshot->>'bqTiming'='pre_lock' AND f.snapshot->>'bqCompleteness'='partial')::int partial,
      count(*) FILTER(WHERE f.snapshot->>'bqTiming'='at_lock')::int at_lock,
      count(*) FILTER(WHERE f.snapshot->>'bqTiming'='missing')::int missing
    FROM bq_cohorts c LEFT JOIN bq_frozen f ON f.revision=c.revision
    WHERE c.revision=${prospectiveRevision} GROUP BY c.started_at`));
  const rows=asRows<{mint:string;symbol:string|null;snapshot:ProspectiveRow}>(await db.execute(sql`
    SELECT f.mint,t.symbol,f.snapshot FROM bq_frozen f LEFT JOIN tokens t USING(mint)
    WHERE f.revision=${prospectiveRevision} ORDER BY f.recorded_at DESC,f.mint LIMIT 100`));
  return {stats,rows};
}

// One cache-only fallback on the newly committed lock, bounded and separately timestamped.
// A fallback received after lock is observational only; it cannot improve the strict pre-lock score.
export async function captureAtLock(db:AppDb,mints:string[]) {
  if(!mints.length)return;
  await db.transaction(async tx=>{
    await tx.execute(sql`SET LOCAL statement_timeout='2500ms'`);
    await tx.execute(sql`
      WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS at)
      INSERT INTO bq_frozen(revision,mint,snapshot)
      SELECT ${fallbackRevision},l.mint,jsonb_build_object('capturedAt',extract(epoch from clock.at)*1000,
        'reason',CASE WHEN clock.at>l.first_locked_at+interval '3 seconds' THEN 'outside_at_lock_window'
          WHEN t.gmgn IS NULL THEN 'source_empty'
          WHEN jsonb_typeof(t.gmgn->'at') IS DISTINCT FROM 'number' OR COALESCE(t.gmgn->>'src','') NOT IN ('rank','info','watch') THEN 'parse_failed'
          WHEN t.gmgn_at IS NULL OR t.gmgn_at>clock.at OR t.gmgn_at<clock.at-interval '15 minutes' THEN 'stale_receipt'
          ELSE 'cache_captured' END,
        'receipt',CASE WHEN clock.at<=l.first_locked_at+interval '3 seconds'
          AND jsonb_typeof(t.gmgn->'at')='number' AND t.gmgn->>'src' IN ('rank','info','watch')
          AND t.gmgn_at BETWEEN clock.at-interval '15 minutes' AND clock.at
          THEN jsonb_build_object('id','lock-cache:'||l.mint,'source',t.gmgn->>'src','at',t.gmgn->'at',
            'receivedAt',extract(epoch from clock.at)*1000,'holders',t.gmgn->'holderCount',
            'smart',t.gmgn->'smartDegen','buy',t.gmgn->'buyPressure','swaps',t.gmgn->'swaps1h',
            'bots',t.gmgn->'botDegenRate','bundlers',t.gmgn->'bundlerRate','top10',t.gmgn->'top10Rate') END)
      FROM conf80_lock_ledger l JOIN tokens t USING(mint) CROSS JOIN clock
      JOIN bq_cohorts c ON c.revision=${prospectiveRevision}
      JOIN bq_cohorts f ON f.revision=${fallbackRevision}
      WHERE l.first_locked_at>=c.started_at AND l.first_locked_at>=clock.at-interval '15 seconds'
        AND l.mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb))
        AND NOT EXISTS(SELECT 1 FROM bq_frozen b WHERE b.revision=${fallbackRevision} AND b.mint=l.mint)
        AND NOT EXISTS(SELECT 1 FROM bq_research_receipts r WHERE r.mint=l.mint
          AND r.observed_at>=l.first_locked_at-interval '15 minutes'
          AND r.observed_at<=r.received_at AND r.received_at<l.first_locked_at
          AND (CASE WHEN jsonb_typeof(r.evidence->'bots')='number' THEN (r.evidence->>'bots')::float8 BETWEEN 0 AND 1 ELSE false END
            OR CASE WHEN jsonb_typeof(r.evidence->'bundlers')='number' THEN (r.evidence->>'bundlers')::float8 BETWEEN 0 AND 1 ELSE false END
            OR CASE WHEN jsonb_typeof(r.evidence->'top10')='number' THEN (r.evidence->>'top10')::float8 BETWEEN 0 AND 1 ELSE false END
            OR CASE WHEN jsonb_typeof(r.evidence->'buy')='number' AND jsonb_typeof(r.evidence->'swaps')='number'
              THEN (r.evidence->>'buy')::float8 BETWEEN 0 AND 1 AND (r.evidence->>'swaps')::float8>=50 ELSE false END))
      ON CONFLICT DO NOTHING`);
  });
}
