import { captureAt, captureConfidence } from "@/lib/pro-alerts/evidence";
import { PRO_MIN_CONFIDENCE } from "@/lib/pro-alerts/readings";
/**
 * Capture worker: schedules snapshots (discovery, lock, follow-ups, triggers, manual), pulls every
 * source with per-source retry, merges fields with completeness status, and prunes raw payloads.
 * Record/display only — never writes to tokens/scores/locks.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { RateLimitError, redactSecrets } from "@/lib/market";
import {
  MAX_SOURCE_ATTEMPTS,
  mergeSources,
  needsGecko,
  retryDelayMs,
  retryableSources,
  type MergeResult,
  type SourceId,
  type SourceResult,
} from "@/lib/capture/fields";
import {
  fetchDexBatch,
  fetchDexOrders,
  fetchGecko,
  fetchGmgnHolders,
  fetchGmgnInfo,
  fetchJupBatch,
  fetchQuotes,
  fetchRugcheck,
  readGmgnCache,
} from "@/lib/capture/sources";
import { runOnceStep } from "@/lib/capture/once";
import { stampLockDecisions } from "@/lib/capture/decision";

const FULL_KINDS = new Set(["discovery", "lock", "manual"]);
export const FOLLOWUPS: { kind: "f15" | "f60" | "f360"; minutes: number }[] = [
  { kind: "f15", minutes: 15 },
  { kind: "f60", minutes: 60 },
  { kind: "f360", minutes: 360 },
];
export const TRIGGER_RULES = {
  volSpikeMinM5: 3000,
  volSpikeRatio: 3,
  momentumUp: 1.5,
  momentumDown: 0.6,
  minGapMinutes: 30,
  maxPerMintPerDay: 4,
  maxPerRun: 5,
};
const GECKO_PER_RUN = 3;
// Safety net for historical or pathological retries; keep evidence and errors, never delete.
export const MAX_SNAPSHOT_CLAIMS = 20;

/** Frozen copy of what Keel itself knew (tokens row) when the snapshot was created. */
export const KEEL_STATE_SQL = `jsonb_build_object(
  'at', now(), 'status', t.status, 'confidence', t.confidence, 'score', t.score,
  'price_usd', t.last_price_usd, 'mcap_at', t.mcap_at, 'mcap_usd', t.last_mcap_usd, 'liq_usd', t.last_liq_usd,
  'vol_m5', t.last_vol_m5, 'vol_h1', t.last_vol_h1, 'vol_h24', t.last_vol_h24,
  'buys_m5', t.last_buys_m5, 'sells_m5', t.last_sells_m5, 'chg_h1', t.last_price_change_h1,
  'top10_pct', t.top10_pct, 'top_holder_pct', t.top_holder_pct, 'rug_score', t.rugcheck_normalised,
  'rug_insiders', t.rug_insiders, 'insider_supply_pct', t.insider_supply_pct, 'total_holders', t.total_holders, 'mint_revoked', t.mint_revoked, 'freeze_revoked', t.freeze_revoked,
  'pair_created_at', t.pair_created_at, 'venue', t.venue, 'graduated', t.graduated,
  'checked_at', t.last_checked_at, 'gmgn_at', t.gmgn_at, 'first_seen_at', t.first_seen_at,
  'score_breakdown', t.score_breakdown, 'confidence_reasons', t.confidence_reasons, 'alert_path', t.alert_path,
  'gmgn', CASE WHEN t.gmgn IS NULL THEN NULL ELSE t.gmgn - 'src' END)`;

// ---------------- scheduling ----------------

export async function ensureSnapshots(db: AppDb): Promise<{ discovery: number; lock: number; followups: number; triggers: number }> {
  const run = async (q: ReturnType<typeof sql.raw>) => asRows<{ n: unknown }>(await db.execute(q))[0]?.n;
  const discovery = await run(sql.raw(`WITH ins AS (
      INSERT INTO capture_snapshots (mint, kind, trigger_reason, due_at, groups, keel_state)
      SELECT t.mint, 'discovery',
        CASE WHEN t.first_seen_at < now() - interval '20 minutes'
          THEN 'late: first seen ' || round(EXTRACT(EPOCH FROM (now() - t.first_seen_at)) / 60) || ' min before this snapshot' END,
        now(), '{1,2,3,4,5,6,7,8,9,10,11}', ${KEEL_STATE_SQL}
      FROM tokens t
      WHERE t.first_seen_at > now() - interval '6 hours' AND t.status <> 'rejected_junk' AND NOT t.sniper_hold
        AND NOT EXISTS (SELECT 1 FROM capture_snapshots s WHERE s.mint = t.mint AND s.kind = 'discovery')
        AND NOT EXISTS (SELECT 1 FROM conf80_locks l WHERE l.mint = t.mint)
      ORDER BY t.first_seen_at DESC LIMIT 30
      ON CONFLICT DO NOTHING RETURNING mint)
    SELECT count(*)::int AS n FROM ins`));
  await db.execute(sql.raw(`INSERT INTO capture_once (mint)
      SELECT s.mint FROM capture_snapshots s WHERE s.kind IN ('discovery', 'lock', 'manual') AND s.created_at > now() - interval '2 hours'
      ON CONFLICT DO NOTHING`));
  const lock = await run(sql.raw(`WITH ins AS (
      INSERT INTO capture_snapshots (mint, kind, trigger_reason, due_at, groups, keel_state)
      SELECT c.mint, 'lock', 'late freeze (lock hook missed)', now(), '{1,2,3,4,5,6,7,8,9,10,11}', ${KEEL_STATE_SQL}
      FROM conf80_locks c JOIN tokens t ON t.mint = c.mint
      WHERE c.locked_at > now() - interval '3 hours'
        AND NOT EXISTS (SELECT 1 FROM capture_snapshots s WHERE s.mint = c.mint AND s.kind = 'lock')
      LIMIT 20
      ON CONFLICT DO NOTHING RETURNING mint)
    SELECT count(*)::int AS n FROM ins`));
  let followups = 0;
  for (const f of FOLLOWUPS) {
    followups += Number(await run(sql.raw(`WITH ins AS (
        INSERT INTO capture_snapshots (mint, kind, due_at, groups, keel_state)
        SELECT d.mint, '${f.kind}', d.created_at + interval '${f.minutes} minutes', '{1,3,6,7,8}', ${KEEL_STATE_SQL}
        FROM capture_snapshots d JOIN tokens t ON t.mint = d.mint
        WHERE d.kind = 'discovery'
          AND d.created_at + interval '${f.minutes} minutes' <= now()
          AND d.created_at + interval '${f.minutes} minutes' > now() - interval '${FOLLOWUP_MAX_LATE}'
          AND NOT EXISTS (SELECT 1 FROM capture_snapshots s WHERE s.mint = d.mint AND s.kind = '${f.kind}')
        ORDER BY d.created_at ASC LIMIT 40
        ON CONFLICT DO NOTHING RETURNING mint)
      SELECT count(*)::int AS n FROM ins`))) || 0;
  }
  const r = TRIGGER_RULES;
  const triggers = await run(sql.raw(`WITH latest AS (
      SELECT DISTINCT ON (s.mint) s.mint, s.created_at, (s.fields->'mcap_usd'->>'v')::float8 AS mc
      FROM capture_snapshots s
      WHERE s.created_at > now() - interval '30 hours' AND s.fields ? 'mcap_usd'
      ORDER BY s.mint, s.created_at DESC
    ), cand AS (
      SELECT t.mint,
        CASE
          WHEN COALESCE(t.last_vol_m5, 0) >= ${r.volSpikeMinM5} AND COALESCE(t.last_vol_m5, 0) * 12 >= ${r.volSpikeRatio} * GREATEST(COALESCE(t.last_vol_h1, 0), 1)
            THEN 'volume spike: 5m $' || round(t.last_vol_m5::numeric) || ' vs 1h $' || round(COALESCE(t.last_vol_h1, 0)::numeric)
          WHEN l.mc > 0 AND t.last_mcap_usd / l.mc >= ${r.momentumUp}
            THEN 'momentum up ' || round(((t.last_mcap_usd / l.mc - 1) * 100)::numeric) || '% since last snapshot'
          WHEN l.mc > 0 AND t.last_mcap_usd / l.mc <= ${r.momentumDown}
            THEN 'momentum down ' || round(((1 - t.last_mcap_usd / l.mc) * 100)::numeric) || '% since last snapshot'
        END AS reason
      FROM tokens t JOIN latest l ON l.mint = t.mint
      WHERE t.status IN ('candidate', 'watching')
        AND t.first_seen_at > now() - interval '24 hours'
        AND t.last_checked_at > now() - interval '15 minutes'
        AND l.created_at < now() - interval '10 minutes'
        AND NOT EXISTS (SELECT 1 FROM capture_snapshots x WHERE x.mint = t.mint AND x.kind = 'trigger' AND x.created_at > now() - interval '${r.minGapMinutes} minutes')
        AND (SELECT count(*) FROM capture_snapshots x WHERE x.mint = t.mint AND x.kind = 'trigger' AND x.created_at > now() - interval '24 hours') < ${r.maxPerMintPerDay}
        AND NOT EXISTS (SELECT 1 FROM capture_snapshots x WHERE x.mint = t.mint AND x.status IN ('pending', 'running', 'retrying'))
    ), ins AS (
      INSERT INTO capture_snapshots (mint, kind, trigger_reason, due_at, groups, keel_state)
      SELECT c.mint, 'trigger', c.reason, now(), '{1,3,6,7,8}', ${KEEL_STATE_SQL}
      FROM cand c JOIN tokens t ON t.mint = c.mint
      WHERE c.reason IS NOT NULL
      LIMIT ${r.maxPerRun}
      RETURNING mint)
    SELECT count(*)::int AS n FROM ins`));
  return { discovery: Number(discovery) || 0, lock: Number(lock) || 0, followups, triggers: Number(triggers) || 0 };
}

/** Called by the Conf80 step for freshly locked mints: freezes Keel's own state at the lock instant. */
export async function queueLockSnapshots(db: AppDb, mints: string[]): Promise<void> {
  if (!mints.length) return;
  const list = JSON.stringify(mints);
  await db.execute(sql.raw(`INSERT INTO capture_snapshots (mint, kind, due_at, groups, keel_state)
    SELECT t.mint, 'lock', now(), '{1,2,3,4,5,6,7,8,9,10,11}', ${KEEL_STATE_SQL}
    FROM tokens t WHERE t.mint IN (SELECT jsonb_array_elements_text('${list.replace(/'/g, "''")}'::jsonb))
    ON CONFLICT DO NOTHING`));
  await db.execute(sql.raw(`INSERT INTO capture_once (mint)
    SELECT jsonb_array_elements_text('${list.replace(/'/g, "''")}'::jsonb) ON CONFLICT DO NOTHING`));
  await stampLockDecisions(db);
}

export type ManualQueue = { id: number | null; note: string };

export async function queueManualSnapshot(db: AppDb, mint: string): Promise<ManualQueue> {
  const recent = asRows<{ id: unknown }>(await db.execute(sql`SELECT id FROM capture_snapshots
    WHERE mint = ${mint} AND kind = 'manual' AND created_at > now() - interval '2 minutes' ORDER BY id DESC LIMIT 1`));
  if (recent[0]) return { id: Number(recent[0].id), note: "a refresh ran under 2 minutes ago; showing that one" };
  const hourly = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM capture_snapshots WHERE kind = 'manual' AND created_at > now() - interval '1 hour'`));
  if ((Number(hourly[0]?.n) || 0) >= 30) return { id: null, note: "refresh limit reached (30 per hour); try again later" };
  const rows = asRows<{ id: unknown }>(await db.execute(sql.raw(`INSERT INTO capture_snapshots (mint, kind, trigger_reason, due_at, groups, keel_state)
    SELECT t.mint, 'manual', 'refresh button', now(), '{1,2,3,4,5,6,7,8,9,10,11}', ${KEEL_STATE_SQL}
    FROM tokens t WHERE t.mint = '${mint.replace(/'/g, "''")}' RETURNING id`)));
  if (!rows[0]) return { id: null, note: "token not tracked by Keel" };
  await db.execute(sql`INSERT INTO capture_once (mint) VALUES (${mint}) ON CONFLICT DO NOTHING`);
  return { id: Number(rows[0].id), note: "queued" };
}

// ---------------- claiming ----------------

type Claimed = { id: number; mint: string; kind: string; groups: number[]; attempts: number; decimals: number | null };

const PRIORITY_SQL = `CASE kind WHEN 'manual' THEN 0 WHEN 'lock' THEN 1 WHEN 'discovery' THEN 2 WHEN 'trigger' THEN 3 WHEN 'f15' THEN 4 WHEN 'f60' THEN 5 ELSE 6 END`;

async function claim(db: AppDb, limit: number, onlyId?: number): Promise<Claimed[]> {
  const filter = onlyId != null ? `id = ${Number(onlyId)}` : `due_at <= now() AND (
      (status IN ('pending', 'retrying') AND next_attempt_at <= now())
      OR (status = 'running' AND lease_until < now()))`;
  const rows = asRows<{ id: unknown; mint: string; kind: string; groups: unknown; attempts: unknown; decimals: unknown }>(await db.execute(sql.raw(`
    WITH c AS (
      UPDATE capture_snapshots s SET status = 'running', lease_until = now() + interval '150 seconds',
        started_at = COALESCE(s.started_at, now()), attempts = s.attempts + 1
      WHERE s.id IN (SELECT id FROM capture_snapshots WHERE ${filter} ORDER BY ${PRIORITY_SQL}, due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING s.id, s.mint, s.kind, s.groups, s.attempts)
    SELECT c.*, t.decimals FROM c LEFT JOIN tokens t ON t.mint = c.mint`)));
  return rows.map((r) => ({
    id: Number(r.id),
    mint: r.mint,
    kind: r.kind,
    groups: Array.isArray(r.groups) ? (r.groups as unknown[]).map(Number) : String(r.groups ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number),
    attempts: Number(r.attempts) || 1,
    decimals: r.decimals == null ? null : Number(r.decimals),
  }));
}

async function release(db: AppDb, ids: number[]): Promise<void> {
  if (!ids.length) return;
  await db.execute(sql.raw(`UPDATE capture_snapshots SET status = CASE WHEN fields IS NULL THEN 'pending' ELSE 'retrying' END,
    lease_until = NULL, attempts = GREATEST(0, attempts - 1), next_attempt_at = now() WHERE id IN (${ids.map(Number).join(",")})`));
}

// ---------------- source storage ----------------

type StoredSource = SourceResult & { attempts: number };

async function loadSources(db: AppDb, ids: number[]): Promise<Map<number, Map<SourceId, StoredSource>>> {
  const out = new Map<number, Map<SourceId, StoredSource>>();
  if (!ids.length) return out;
  const rows = asRows<{ snapshot_id: unknown; source: SourceId; status: string; http_status: unknown; reason: string | null; latency_ms: unknown; attempts: unknown; fetched_at: unknown; parsed: unknown }>(
    await db.execute(sql.raw(`SELECT snapshot_id, source, status, http_status, reason, latency_ms, attempts, fetched_at, parsed FROM capture_sources WHERE snapshot_id IN (${ids.map(Number).join(",")})`)),
  );
  for (const r of rows) {
    const id = Number(r.snapshot_id);
    const m = out.get(id) ?? new Map<SourceId, StoredSource>();
    m.set(r.source, {
      source: r.source,
      status: r.status as SourceResult["status"],
      http: r.http_status == null ? null : Number(r.http_status),
      reason: r.reason,
      latencyMs: r.latency_ms == null ? null : Number(r.latency_ms),
      attempts: Number(r.attempts) || 1,
      fetchedAt: r.fetched_at ? new Date(String(r.fetched_at)).toISOString() : undefined,
      parsed: (typeof r.parsed === "string" ? JSON.parse(r.parsed) : r.parsed) as SourceResult["parsed"],
    });
    out.set(id, m);
  }
  return out;
}

async function saveSource(db: AppDb, snap: Claimed, res: SourceResult, previousAttempts: number): Promise<StoredSource> {
  const attempts = previousAttempts + 1;
  const raw = res.raw === undefined ? null : JSON.stringify(res.raw);
  const parsed = res.parsed ? JSON.stringify(res.parsed) : null;
  await db.execute(sql`INSERT INTO capture_sources (snapshot_id, mint, source, status, http_status, reason, latency_ms, attempts, fetched_at, parsed, raw)
    VALUES (${snap.id}, ${snap.mint}, ${res.source}, ${res.status}, ${res.http ?? null}, ${res.reason ?? null}, ${res.latencyMs ?? null}, ${attempts},
      ${res.fetchedAt ?? new Date().toISOString()}::timestamptz, ${parsed}::jsonb, ${raw}::jsonb)
    ON CONFLICT (snapshot_id, source) DO UPDATE SET status = EXCLUDED.status, http_status = EXCLUDED.http_status, reason = EXCLUDED.reason,
      latency_ms = EXCLUDED.latency_ms, attempts = EXCLUDED.attempts, fetched_at = EXCLUDED.fetched_at,
      parsed = EXCLUDED.parsed, raw = COALESCE(EXCLUDED.raw, capture_sources.raw)`);
  return { ...res, attempts };
}

async function onceResult(db: AppDb, mint: string): Promise<SourceResult> {
  const rows = asRows<{ status: string; reason: string | null; parsed: unknown; captured_at: unknown; attempts: unknown }>(
    await db.execute(sql`SELECT status, reason, parsed, captured_at, attempts FROM capture_once WHERE mint = ${mint}`),
  );
  const r = rows[0];
  if (!r) return { source: "helius_once", status: "error", reason: "trace not queued" };
  if (r.status === "done") {
    return {
      source: "helius_once",
      status: "ok",
      reason: r.reason,
      parsed: (typeof r.parsed === "string" ? JSON.parse(r.parsed) : r.parsed) as SourceResult["parsed"],
      fetchedAt: r.captured_at ? new Date(String(r.captured_at)).toISOString() : undefined,
    };
  }
  if (r.status !== "final" && typeof r.reason === "string" && r.reason.startsWith("budget:")) {
    return { source: "helius_once", status: "error", reason: r.reason };
  }
  const why = r.status === "final" ? `gave up after ${r.attempts} tries: ${r.reason ?? "error"}` : r.reason ? `queued, last try: ${r.reason}` : "queued (runs once per token)";
  return { source: "helius_once", status: "error", reason: why };
}

// ---------------- merge + finish ----------------

async function finish(db: AppDb, snap: Claimed, sources: Map<SourceId, StoredSource>): Promise<MergeResult> {
  const list: SourceResult[] = [...sources.values()];
  if (snap.groups.some((g) => g === 9 || g === 10)) list.push(await onceResult(db, snap.mint));
  const merged = mergeSources(snap.groups, list, { lightSnapshot: !FULL_KINDS.has(snap.kind) });
  const retry = retryableSources([...sources.values()], MAX_SOURCE_ATTEMPTS);
  const maxAttempts = Math.max(1, ...[...sources.values()].filter((s) => retry.includes(s.source)).map((s) => s.attempts));
  const canRetry=retry.length>0 && snap.attempts<MAX_SNAPSHOT_CLAIMS;
  const status = canRetry ? "retrying" : merged.errors > 0 || retry.length > 0 ? "partial" : "done";
  const next = canRetry ? new Date(Date.now() + retryDelayMs(maxAttempts)).toISOString() : new Date().toISOString();
  await db.execute(sql`UPDATE capture_snapshots SET status = ${status}, lease_until = NULL, next_attempt_at = ${next}::timestamptz,
    completed_at = CASE WHEN ${status} <> 'retrying' OR jsonb_typeof(${JSON.stringify(merged.fields)}::jsonb#>'{mcap_usd,v}') = 'number'
      THEN COALESCE(completed_at, now()) ELSE completed_at END,
    fields = ${JSON.stringify(merged.fields)}::jsonb, landed = ${merged.landed}, missing = ${merged.missing}, errors = ${merged.errors},
    na = ${merged.na}, total = ${merged.total}, disagreements = ${merged.disagreements}
    WHERE id = ${snap.id}`);
  return merged;
}

/** Re-merge snapshots after a late source (Helius once-trace) lands. No network calls. */
export async function remergeForMint(db: AppDb, mint: string): Promise<number> {
  const snaps = asRows<{ id: unknown; kind: string; groups: unknown; attempts: unknown }>(await db.execute(sql`SELECT id, kind, groups, attempts FROM capture_snapshots
    WHERE mint = ${mint} AND fields IS NOT NULL AND status IN ('done', 'partial') AND 9 = ANY(groups)`));
  if (!snaps.length) return 0;
  const claimed: Claimed[] = snaps.map((s) => ({
    id: Number(s.id),
    mint,
    kind: s.kind,
    groups: Array.isArray(s.groups) ? (s.groups as unknown[]).map(Number) : String(s.groups ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number),
    attempts: Number(s.attempts) || 1,
    decimals: null,
  }));
  const stored = await loadSources(db, claimed.map((c) => c.id));
  for (const c of claimed) await finish(db, c, stored.get(c.id) ?? new Map());
  return claimed.length;
}

function need(existing: StoredSource | undefined): boolean {
  if (!existing) return true;
  return existing.status === "error" && existing.attempts < MAX_SOURCE_ATTEMPTS;
}

function attemptsOf(existing: StoredSource | undefined): number {
  return existing?.attempts ?? 0;
}

export type CaptureRun = {
  scheduled?: Awaited<ReturnType<typeof ensureSnapshots>>;
  claimed: number;
  finished: number;
  released: number;
  once?: Awaited<ReturnType<typeof runOnceStep>>;
  pruned?: number;
  expired?: number;
  note?: string;
};

/** Process claimed snapshots. Batches DexScreener (≤30) and Jupiter (≤100); everything else per mint. */
type CapturePassMemo={results:Map<string,SourceResult>;paused:Map<SourceId,string>};
function newPassMemo():CapturePassMemo{return {results:new Map(),paused:new Map()};}
export async function processSnapshots(db: AppDb, snaps: Claimed[], deadline: number, memo=newPassMemo()): Promise<{ finished: number; released: number }> {
  if (!snaps.length) return { finished: 0, released: 0 };
  const stored = await loadSources(db, snaps.map((s) => s.id));
  const sourcesOf = (id: number) => {
    const m = stored.get(id) ?? new Map<SourceId, StoredSource>();
    stored.set(id, m);
    return m;
  };

  // Close pathological historical retries with their existing evidence only.
  // Do this before the batched pulls so an exhausted snapshot cannot spend quota.
  const exhausted=snaps.filter(s=>s.attempts>=MAX_SNAPSHOT_CLAIMS);
  let closed=0;
  const closeFailed:number[]=[];
  for (const snap of exhausted) {
    try { await finish(db,snap,sourcesOf(snap.id)); closed++; }
    catch {closeFailed.push(snap.id);}
  }
  snaps=snaps.filter(s=>s.attempts<MAX_SNAPSHOT_CLAIMS);
  if(!snaps.length){await release(db,closeFailed);return {finished:closed,released:closeFailed.length};}
  // Batched pulls first.
  const dexMints = snaps.filter((s) => need(sourcesOf(s.id).get("dex"))).map((s) => s.mint);
  const jupMints = snaps.filter((s) => need(sourcesOf(s.id).get("jup"))).map((s) => s.mint);
  let dex = new Map<string, SourceResult>();
  let jup = new Map<string, SourceResult>();
  try {
    if (dexMints.length) dex = await fetchDexBatch(db, dexMints);
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    for (const m of dexMints) dex.set(m, { source: "dex", status: "error", reason: `DexScreener ${error.reason} limit (deferred)` });
  }
  try {
    if(jupMints.length){
      const paused=memo.paused.get("jup");
      if(paused)for(const m of jupMints)jup.set(m,{source:"jup",status:"error",reason:"Deferred in this run after "+paused});
      else jup=await fetchJupBatch(db,jupMints);
    }
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    for (const m of jupMints) jup.set(m, { source: "jup", status: "error", reason: `Jupiter ${error.reason} limit (deferred)` });
  }

  // Within this lease, avoid repeating the same source/mint request for overlapping snapshots.
  // Stop calling a source for the rest of the run once its provider returns an explicit throttle.
  const runResults=memo.results;
  const pausedSources=memo.paused;
  const jupThrottle=[...jup.values()].find(r=>r.status==="error"&&(r.http===429||/429|rate limited|budget limit/i.test(r.reason??"")));
  if(jupThrottle){const reason=(jupThrottle.reason??"HTTP 429").replace(/^(Deferred in this run after )+/i,"").slice(0,200);pausedSources.set("jup",reason);pausedSources.set("jup_quote",reason);}
  let finished = closed;
  let geckoLeft = GECKO_PER_RUN;
  const leftover: number[] = [...closeFailed];
  for (const snap of snaps) {
    if (deadline - Date.now() < 9_000) {
      leftover.push(snap.id);
      continue;
    }
    const src = sourcesOf(snap.id);
    const full = FULL_KINDS.has(snap.kind);
    const put = async (res: SourceResult) => {
      src.set(res.source, await saveSource(db, snap, res, attemptsOf(src.get(res.source))));
    };
    const guarded = async (id: SourceId, run: () => Promise<SourceResult>) => {
      if (!need(src.get(id)) || deadline - Date.now() < 5_000) return;
      const key=id+":"+snap.mint;
      const cached=runResults.get(key);
      if(cached){await put(cached);return;}
      const paused=pausedSources.get(id);
      if(paused){await put({source:id,status:"error",reason:"Deferred in this run after "+paused});return;}
      let res:SourceResult;
      try {res=await run();}
      catch (error) {
        const reason = error instanceof RateLimitError ? `${error.provider} ${error.reason} limit (deferred)` : redactSecrets(error instanceof Error ? error.message : "failed");
        res={source:id,status:"error",reason:reason.slice(0,200)};
      }
      res={...res,fetchedAt:res.fetchedAt??new Date().toISOString()};
      // Jupiter quote size depends on the snapshot-specific reference price: never share its result.
      if(id!=="jup_quote"&&res.status==="ok")runResults.set(key,res);
      if(res.status==="error"&&(res.http===429||/429|rate limited|budget limit|hourly cap/i.test(res.reason??"")))pausedSources.set(id,(res.reason??"HTTP 429").replace(/^(Deferred in this run after )+/i,"").slice(0,200));
      await put(res);
    };
    try {
      if (dex.has(snap.mint)) await put(dex.get(snap.mint)!);
      if (jup.has(snap.mint)) await put(jup.get(snap.mint)!);
      await guarded("rugcheck", () => fetchRugcheck(db, snap.mint));
      const price = (src.get("dex")?.parsed?.price_usd ?? src.get("jup")?.parsed?.price_usd ?? null) as number | null;
      const decimals = (src.get("jup")?.parsed?.decimals as number | undefined) ?? snap.decimals;
      await guarded("jup_quote", () => fetchQuotes(db, snap.mint, typeof price === "number" ? price : null, decimals ?? null));
      // Fallback for market + pool groups when DexScreener failed or has no pair.
      const dexRes = src.get("dex");
      const dexEmpty = needsGecko(dexRes);
      if (dexEmpty && geckoLeft > 0 && need(src.get("gecko"))) {
        geckoLeft -= 1;
        await guarded("gecko", () => fetchGecko(db, snap.mint));
      }
      if (full) {
        await guarded("gmgn_info", () => fetchGmgnInfo(db, snap.mint));
        await guarded("gmgn_holders", () => fetchGmgnHolders(db, snap.mint));
        if(src.get("gmgn_info")?.status!=="ok"||src.get("gmgn_holders")?.status!=="ok")await guarded("gmgn_cache",()=>readGmgnCache(db,snap.mint));
        await guarded("dex_orders", () => fetchDexOrders(db, snap.mint));
      } else {
        await guarded("gmgn_cache", () => readGmgnCache(db, snap.mint));
      }
      await finish(db, snap, src);
      finished += 1;
    } catch (error) {
      console.warn("[keel] capture snapshot", snap.id, redactSecrets(error instanceof Error ? error.message : "failed"));
      leftover.push(snap.id);
    }
  }
  await release(db, leftover);
  return { finished, released: leftover.length };
}

async function tryLease(db: AppDb, holder: string, seconds: number): Promise<boolean> {
  const rows = asRows<{ k: string }>(await db.execute(sql`INSERT INTO capture_state (k, v, updated_at) VALUES ('lease', ${holder}, now() + (${seconds} * interval '1 second'))
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = EXCLUDED.updated_at
    WHERE capture_state.updated_at < now()
    RETURNING k`));
  return rows.length > 0;
}

async function dropLease(db: AppDb, holder: string): Promise<void> {
  await db.execute(sql`UPDATE capture_state SET updated_at = now() - interval '1 second' WHERE k = 'lease' AND v = ${holder}`);
}

export async function pruneCapture(db: AppDb): Promise<number> {
  const last = asRows<{ updated_at: unknown }>(await db.execute(sql`SELECT updated_at FROM capture_state WHERE k = 'last_prune'`))[0];
  if (last && Date.now() - new Date(String(last.updated_at)).getTime() < 60 * 60_000) return 0;
  await db.execute(sql`INSERT INTO capture_state (k, v, updated_at) VALUES ('last_prune', 'ok', now()) ON CONFLICT (k) DO UPDATE SET updated_at = now()`);
  const a = asRows<{ n: unknown }>(await db.execute(sql`WITH u AS (
      UPDATE capture_sources c SET raw = NULL FROM capture_snapshots s
      WHERE s.id = c.snapshot_id AND c.raw IS NOT NULL AND s.kind <> 'lock'
        AND (c.fetched_at < now() - interval '7 days' OR (s.kind IN ('f15', 'f60', 'f360', 'trigger') AND c.fetched_at < now() - interval '2 days'))
      RETURNING 1)
    SELECT count(*)::int AS n FROM u`));
  const b = asRows<{ n: unknown }>(await db.execute(sql`WITH d AS (
      DELETE FROM capture_snapshots s
      WHERE s.kind IN ('f15', 'f60', 'f360', 'trigger') AND s.created_at < now() - interval '60 days'
        AND (NOT COALESCE(${captureConfidence} BETWEEN ${PRO_MIN_CONFIDENCE} AND 100
          AND trunc(${captureConfidence}) = ${captureConfidence}, false)
          OR EXISTS (SELECT 1 FROM pro_suggested_alerts a WHERE a.mint = s.mint AND a.had_snapshot
            AND a.entry_at <= ${captureAt}))
      RETURNING 1)
    SELECT count(*)::int AS n FROM d`));
  return (Number(a[0]?.n) || 0) + (Number(b[0]?.n) || 0);
}

/** A fixed-horizon follow-up read more than this past due no longer measures its horizon (f360 read at 9h). */
export const FOLLOWUP_MAX_LATE = "2 hours";

/**
 * Lock/manual/discovery snapshots always run first (PRIORITY_SQL); when those keep the worker busy, f15/f60/f360
 * rows pile up. Instead of reading them hours late (mislabelled data), close never-started ones as 'expired'.
 */
export async function expireStaleFollowUps(db: AppDb): Promise<number> {
  const rows = asRows<{ n: unknown }>(await db.execute(sql.raw(`WITH e AS (
      UPDATE capture_snapshots SET status = 'expired', completed_at = now(), lease_until = NULL
      WHERE kind IN ('f15', 'f60', 'f360') AND status = 'pending' AND attempts = 0 AND fields IS NULL
        AND due_at < now() - interval '${FOLLOWUP_MAX_LATE}'
      RETURNING 1)
    SELECT count(*)::int AS n FROM e`)));
  return Number(rows[0]?.n) || 0;
}

/** One capture pass (cron). Never throws. */
export async function runCaptureStep(db: AppDb, deadline: number): Promise<CaptureRun> {
  const out: CaptureRun = { claimed: 0, finished: 0, released: 0 };
  const holder = `capture:${crypto.randomUUID()}`;
  try {
    if (!(await tryLease(db, holder, Math.ceil((deadline - Date.now()) / 1000) + 20))) return { ...out, note: "another capture run holds the lease" };
    try {
      out.scheduled = await ensureSnapshots(db);
      await stampLockDecisions(db);
      out.expired = await expireStaleFollowUps(db);
      const memo=newPassMemo();
      while (deadline - Date.now() > 20_000) {
        const batch = await claim(db, 10);
        if (!batch.length) break;
        out.claimed += batch.length;
        const r = await processSnapshots(db, batch, deadline - 10_000,memo);
        out.finished += r.finished;
        out.released += r.released;
        if (r.finished === 0) break;
      }
      if (deadline - Date.now() > 20_000) {
        out.once = await runOnceStep(db, deadline - 5_000, 3);
        for (const mint of out.once.mints) await remergeForMint(db, mint);
      }
      // Owner requires historical rows retained during this release.
      out.pruned = 0;
    } finally {
      await dropLease(db, holder);
    }
  } catch (error) {
    console.error("[keel] capture step", redactSecrets(error instanceof Error ? error.message : "failed"));
    out.note = "capture failed";
  }
  return out;
}

/** Manual refresh: queue + process this one snapshot inline. */
export async function runManualRefresh(db: AppDb, mint: string, deadline: number): Promise<{ id: number | null; note: string; status?: string; landed?: number; total?: number }> {
  const q = await queueManualSnapshot(db, mint);
  if (q.id == null || q.note !== "queued") return q;
  const batch = await claim(db, 1, q.id);
  if (batch.length) await processSnapshots(db, batch, deadline);
  if (deadline - Date.now() > 25_000) {
    try {
      const once = await runOnceStep(db, deadline - 3_000, 1, mint);
      if (once.ran) await remergeForMint(db, mint);
    } catch {
      // once-trace retries on the next cron pass
    }
  }
  const row = asRows<{ status: string; landed: unknown; total: unknown }>(await db.execute(sql`SELECT status, landed, total FROM capture_snapshots WHERE id = ${q.id}`))[0];
  return { id: q.id, note: q.note, status: row?.status, landed: Number(row?.landed) || 0, total: Number(row?.total) || 0 };
}
