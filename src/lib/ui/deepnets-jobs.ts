import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppDb } from "../db";
import { asRows, asJson, asNumber } from "../db/rows";
import { deepnetsCaptureDraft } from "./deepnets-capture";
import { insertDeepnetsReview } from "./deepnets-data";
import { WALLET_ORIGIN_SQL } from "../sources/enabled";

export type CaptureResult = Extract<ReturnType<typeof deepnetsCaptureDraft>, { state: "draft" }>;
type JobRow = { mint: string; state: string; requested_at: unknown; updated_at: unknown; result: unknown; failure: string | null };
const view = (r?: JobRow) => r ? { mint:r.mint, state:r.state, requestedAt:r.requested_at, updatedAt:r.updated_at, result:asJson<CaptureResult>(r.result), failure:r.failure } : null;

export async function readCapture(db: AppDb, mint: string) {
  const rows = asRows<JobRow>(await db.execute(sql`SELECT mint,
    CASE WHEN state='queued' AND requested_at < now()-interval '15 minutes' THEN 'failed'
         WHEN state='running' AND lease_until < now() THEN 'failed' ELSE state END AS state,
    requested_at,updated_at,result,
    CASE WHEN state='queued' AND requested_at < now()-interval '15 minutes' THEN 'Worker did not claim in time'
         WHEN state='running' AND lease_until < now() THEN 'Worker did not complete in time' ELSE failure END AS failure
    FROM deepnets_capture_jobs WHERE mint=${mint}`));
  return view(rows[0]);
}
export async function requestCapture(db: AppDb, mint: string) {
  const rows=asRows<JobRow>(await db.execute(sql`
    INSERT INTO deepnets_capture_jobs(mint,state)
    SELECT t.mint,'queued' FROM tokens t JOIN conf80_locks c USING(mint)
      WHERE t.mint=${mint} AND t.status='watching' AND t.last_mcap_usd>=5000
        AND t.price_at>=now()-interval '30 minutes' AND ${sql.raw(WALLET_ORIGIN_SQL)} AND NOT EXISTS(SELECT 1 FROM keel_deepnets_reviews d WHERE d.mint=t.mint)
    ON CONFLICT (mint) DO UPDATE SET state='queued',requested_at=now(),updated_at=now(),lease=NULL,lease_until=NULL,result=NULL,failure=NULL
      WHERE deepnets_capture_jobs.state='failed'
        OR (deepnets_capture_jobs.state='queued' AND deepnets_capture_jobs.requested_at < now()-interval '15 minutes')
        OR (deepnets_capture_jobs.state='running' AND deepnets_capture_jobs.lease_until < now())
    RETURNING mint,state,requested_at,updated_at,result,failure`));
  return view(rows[0]) ?? await readCapture(db,mint);
}
export async function claimCapture(db: AppDb, mint?: string) {
  const lease=randomUUID();
  const rows=asRows<{mint:string;lease:string}>(await db.execute(sql`
    WITH chosen AS (SELECT j.mint FROM deepnets_capture_jobs j JOIN tokens t USING(mint) JOIN conf80_locks c USING(mint)
      WHERE j.state='queued' AND j.requested_at>=now()-interval '15 minutes'
        AND ${mint ? sql`j.mint=${mint}` : sql`TRUE`}
        AND t.status='watching' AND t.last_mcap_usd>=5000 AND t.price_at>=now()-interval '30 minutes'
        AND ${sql.raw(WALLET_ORIGIN_SQL)} AND NOT EXISTS(SELECT 1 FROM keel_deepnets_reviews d WHERE d.mint=j.mint)
      ORDER BY j.requested_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED)
    UPDATE deepnets_capture_jobs j SET state='running',lease=${lease}::uuid,lease_until=now()+interval '3 minutes',updated_at=now()
    FROM chosen WHERE j.mint=chosen.mint RETURNING j.mint,j.lease`));
  return rows[0] ?? null;
}
export async function finishCapture(db: AppDb,mint:string,lease:string,e:{url:string;text:string;visibleMintConfirmed:boolean}|null,reason?:string) {
  const result=e ? deepnetsCaptureDraft({...e,mint,capturedAt:new Date().toISOString()}) : null;
  const draft=result?.state==="draft" ? result : null;
  const failure=draft ? null : reason || result?.state || "Capture unavailable";
  const rows=asRows<JobRow>(await db.execute(sql`
    UPDATE deepnets_capture_jobs SET state=${draft?"draft":"failed"},result=${draft?JSON.stringify(draft):null}::jsonb,
      failure=${failure},updated_at=now(),lease=NULL,lease_until=NULL
    WHERE mint=${mint} AND lease=${lease}::uuid AND state='running' AND lease_until>=now()
    RETURNING mint,state,requested_at,updated_at,result,failure`));
  return view(rows[0]);
}
export async function saveCapture(db:AppDb,mint:string,acceptAge:boolean) {
  const job=await readCapture(db,mint);
  const data=job?.state==="draft"?job.result:null;
  if (!data || !data.completeRequiredFields || data.draft.safeLiquidity===null) return {ok:false,reason:"Incomplete capture"} as const;
  if ((data.analysisAgeHoursApprox===null || data.analysisAgeHoursApprox>6 || Date.now()-Date.parse(data.capturedAt)>6*3600000) && !acceptAge)
    return {ok:false,reason:"Confirm the age of the source report"} as const;
  const saved=await insertDeepnetsReview(db,data.draft);
  if (!saved.ok) return {ok:false,reason:"Existing review preserved"} as const;
  await db.execute(sql`UPDATE deepnets_capture_jobs SET state='saved',updated_at=now() WHERE mint=${mint} AND state='draft'`);
  return {ok:true,review:saved.review} as const;
}

/** Small list only, no provider request. Use actual quote timestamp and wallet-origin filter. */
export async function loadCaptureCandidates(db:AppDb) {
  const rows=asRows<{mint:string;symbol:string|null;confidence:unknown;mc:unknown}>(await db.execute(sql`
    SELECT t.mint,t.symbol,c.entry_confidence AS confidence,t.last_mcap_usd AS mc
    FROM tokens t JOIN conf80_locks c USING(mint)
    LEFT JOIN keel_deepnets_reviews d USING(mint)
    WHERE d.mint IS NULL AND t.status='watching' AND t.last_mcap_usd>=5000
      AND t.price_at>=now()-interval '30 minutes' AND ${sql.raw(WALLET_ORIGIN_SQL)}
    ORDER BY c.locked_at DESC LIMIT 50`));
  return rows.map(r=>({mint:r.mint,symbol:r.symbol||r.mint.slice(0,8),confidence:asNumber(r.confidence),mc:asNumber(r.mc)}));
}
