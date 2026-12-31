import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";

export const STAGES = ["COLLECT", "PARSE", "SCORE_LOCK", "TRACK", "ALERT"] as const;
export type Stage = typeof STAGES[number];
export type Claim = { run_id: string; stage: number; attempts: number; attempt_token: string };
export const MAX_ATTEMPTS = 4;
export const SLOT_MS = 5 * 60_000;
export const LEASE_MS = 300_000; // exceeds route maxDuration=240s, including clock skew margin

/** Atomic serialized admission and recovery. Never claim successors before their predecessor completes.
 * One active chain prevents infinite scheduled backlog if work is slower than cadence. */
export async function claimStage(db: AppDb, nowMs = Date.now()): Promise<Claim | null> {
  const slot = Math.floor(nowMs / SLOT_MS);
  const now = new Date(nowMs).toISOString();
  const token = crypto.randomUUID();
  return db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(1262830924, 404)`);
    // Expired last attempt becomes failed; successors visibly blocked. No deletion.
    await tx.execute(sql`WITH dead AS (
      UPDATE keel_pipeline_stage_receipts SET status='failed',finished_at=${now}::timestamptz,error_code='lease_expired'
      WHERE status='running' AND lease_until<=${now}::timestamptz AND attempts>=${MAX_ATTEMPTS}
      RETURNING run_id,stage
    ) UPDATE keel_pipeline_stage_receipts r SET status='blocked',finished_at=${now}::timestamptz,error_code='predecessor_failed'
      FROM dead WHERE r.run_id=dead.run_id AND r.stage>dead.stage AND r.status='pending'`);
    await tx.execute(sql`INSERT INTO keel_pipeline_stage_receipts(run_id,stage,run_after)
      SELECT ${slot}, s, ${now}::timestamptz FROM generate_series(0,4) AS s
      WHERE NOT EXISTS (SELECT 1 FROM keel_pipeline_stage_receipts WHERE status IN ('pending','running'))
      ON CONFLICT DO NOTHING`);
    const result = await tx.execute(sql`WITH ready AS (
      SELECT run_id,stage FROM keel_pipeline_stage_receipts r
      WHERE (status='pending' AND run_after<=${now}::timestamptz OR status='running' AND lease_until<=${now}::timestamptz)
      AND attempts<${MAX_ATTEMPTS}
      AND NOT EXISTS (SELECT 1 FROM keel_pipeline_stage_receipts p WHERE p.run_id=r.run_id AND p.stage<r.stage AND p.status<>'done')
      ORDER BY run_id,stage LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE keel_pipeline_stage_receipts r SET status='running', attempts=r.attempts+1,attempt_token=${token},
        started_at=${now}::timestamptz,lease_until=${new Date(nowMs+LEASE_MS).toISOString()}::timestamptz,error_code=NULL
      FROM ready WHERE r.run_id=ready.run_id AND r.stage=ready.stage
      RETURNING r.run_id::text,r.stage,r.attempts,r.attempt_token`);
    return asRows<Claim>(result)[0] ?? null;
  });
}

/** Fenced receipt. Late owners cannot settle a reclaimed attempt. Results are counters/status only (no raw payloads/secrets). */
export async function settleStage(db: AppDb, claim: Claim, result: Record<string, unknown> | null, nowMs = Date.now()): Promise<boolean> {
  const now = new Date(nowMs).toISOString();
  const ok = result !== null;
  const status = ok ? 'done' : claim.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
  const delay = Math.min(120_000, 15_000 * 2 ** (claim.attempts-1));
  return db.transaction(async tx => {
    const rows = asRows(await tx.execute(sql`UPDATE keel_pipeline_stage_receipts SET status=${status},
      finished_at=${now}::timestamptz,lease_until=NULL,result=${JSON.stringify(result)}::jsonb,
      error_code=${ok ? null : 'stage_failed'},run_after=${new Date(nowMs+delay).toISOString()}::timestamptz
      WHERE run_id=${claim.run_id}::bigint AND stage=${claim.stage} AND status='running' AND attempt_token=${claim.attempt_token}
      RETURNING run_id`));
    if (rows.length && status==='failed') await tx.execute(sql`UPDATE keel_pipeline_stage_receipts SET status='blocked',finished_at=${now}::timestamptz,error_code='predecessor_failed'
      WHERE run_id=${claim.run_id}::bigint AND stage>${claim.stage} AND status='pending'`);
    return rows.length === 1;
  });
}

export type StageWork = (stage: Stage) => Promise<Record<string, unknown>>;
export async function runStageTick(db:AppDb, work:StageWork) {
  const claim = await claimStage(db);
  if (!claim) return { skipped: 'no stage due or active' };
  const stage = STAGES[claim.stage]!;
  try {
    const result=await work(stage);
    const settled=await settleStage(db,claim,result);
    return { runId:claim.run_id,stage,attempt:claim.attempts,settled,result };
  } catch {
    // Avoid logging provider payloads. The receipt is retryable, not a false success.
    const settled=await settleStage(db,claim,null);
    return { runId:claim.run_id,stage,attempt:claim.attempts,settled,error:'stage_failed' };
  }
}
