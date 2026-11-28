/** Read models for the token page "Data capture" section and the /coverage page. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { FIELDS, type MergedField, type SourceId } from "@/lib/capture/fields";
import { buildLockDecision, type LockDecision } from "@/lib/capture/decision";

export type CaptureSourceRow = {
  source: SourceId;
  status: string;
  http: number | null;
  reason: string | null;
  latencyMs: number | null;
  attempts: number;
  fetchedAt: string | null;
  hasRaw: boolean;
};

export type CaptureSnapshotView = {
  id: number;
  kind: string;
  reason: string | null;
  createdAt: string;
  dueAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  status: string;
  attempts: number;
  groups: number[];
  landed: number | null;
  missing: number | null;
  errors: number | null;
  na: number | null;
  total: number | null;
  disagreements: number | null;
  keel: Record<string, unknown> | null;
  fields: Record<string, MergedField> | null;
  sources: CaptureSourceRow[];
};

export type CaptureOnceView = { status: string; attempts: number; reason: string | null; calls: number; capturedAt: string | null } | null;

export type APlusDecision = {
  qualifiedNow: boolean;
  firstQualifiedAt: string | null;
  lastQualifiedAt: string | null;
  path: string | null;
  metricsAtQualify: Record<string, unknown> | null;
  metricsAtQualifyRecorded: boolean;
  failReasonsNow: string[];
  metricsNow: Record<string, unknown> | null;
  evaluatedAt: string | null;
} | null;

export type CaptureView = { snapshots: CaptureSnapshotView[]; once: CaptureOnceView; available: boolean; lock: LockDecision | null; aPlus: APlusDecision };

const iso = (v: unknown) => (v == null ? null : new Date(String(v)).toISOString());
const json = <T,>(v: unknown): T | null => (v == null ? null : typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
const groupsOf = (v: unknown): number[] =>
  Array.isArray(v) ? v.map(Number) : String(v ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number);

export async function loadCaptureView(db: AppDb, mint: string): Promise<CaptureView> {
  try {
    const snaps = asRows<Record<string, unknown>>(await db.execute(sql`SELECT id, kind, trigger_reason, created_at, due_at, started_at, completed_at, status, attempts,
        groups, landed, missing, errors, na, total, disagreements, keel_state, fields, decision
      FROM capture_snapshots WHERE mint = ${mint} ORDER BY created_at ASC, id ASC LIMIT 60`));
    const ids = snaps.map((s) => Number(s.id));
    const sources = ids.length
      ? asRows<Record<string, unknown>>(await db.execute(sql.raw(`SELECT snapshot_id, source, status, http_status, reason, latency_ms, attempts, fetched_at, (raw IS NOT NULL) AS has_raw
          FROM capture_sources WHERE snapshot_id IN (${ids.join(",")}) ORDER BY source`)))
      : [];
    const bySnap = new Map<number, CaptureSourceRow[]>();
    for (const r of sources) {
      const id = Number(r.snapshot_id);
      const list = bySnap.get(id) ?? [];
      list.push({
        source: r.source as SourceId,
        status: String(r.status),
        http: r.http_status == null ? null : Number(r.http_status),
        reason: (r.reason as string | null) ?? null,
        latencyMs: r.latency_ms == null ? null : Number(r.latency_ms),
        attempts: Number(r.attempts) || 1,
        fetchedAt: iso(r.fetched_at),
        hasRaw: r.has_raw === true || r.has_raw === "t",
      });
      bySnap.set(id, list);
    }
    const once = asRows<Record<string, unknown>>(await db.execute(sql`SELECT status, attempts, reason, calls, captured_at FROM capture_once WHERE mint = ${mint}`))[0];
    const lockRow = asRows<Record<string, unknown>>(await db.execute(sql`SELECT c.locked_at, c.entry_mcap_usd, c.mcap_source, c.ready_at, c.mcap_crossed_at, r.ready_mcap_usd FROM conf80_locks c LEFT JOIN conf80_ready r ON r.mint = c.mint WHERE c.mint = ${mint}`))[0];
    const lockSnap = snaps.find((s) => s.kind === "lock");
    let lock: LockDecision | null = lockSnap ? json<LockDecision>(lockSnap.decision) : null;
    if (!lock && lockSnap?.keel_state) lock = buildLockDecision(json(lockSnap.keel_state), iso(lockRow?.locked_at), lockRow ?? null);
    const ap = asRows<Record<string, unknown>>(await db.execute(sql`SELECT qualified, path, fail_reasons, metrics, evaluated_at, first_qualified_at, last_qualified_at,
        qualified_path, qualified_metrics FROM a_plus_evals WHERE mint = ${mint}`))[0];
    const aPlus: APlusDecision = ap
      ? {
          qualifiedNow: ap.qualified === true || ap.qualified === "t",
          firstQualifiedAt: iso(ap.first_qualified_at),
          lastQualifiedAt: iso(ap.last_qualified_at),
          path: ((ap.qualified_path ?? ap.path) as string | null) ?? null,
          metricsAtQualify: json<Record<string, unknown>>(ap.qualified_metrics),
          metricsAtQualifyRecorded: ap.qualified_metrics != null,
          failReasonsNow: json<string[]>(ap.fail_reasons) ?? [],
          metricsNow: json<Record<string, unknown>>(ap.metrics),
          evaluatedAt: iso(ap.evaluated_at),
        }
      : null;
    return {
      available: true,
      lock,
      aPlus,
      once: once
        ? { status: String(once.status), attempts: Number(once.attempts) || 0, reason: (once.reason as string | null) ?? null, calls: Number(once.calls) || 0, capturedAt: iso(once.captured_at) }
        : null,
      snapshots: snaps.map((s) => ({
        id: Number(s.id),
        kind: String(s.kind),
        reason: (s.trigger_reason as string | null) ?? null,
        createdAt: iso(s.created_at)!,
        dueAt: iso(s.due_at),
        startedAt: iso(s.started_at),
        completedAt: iso(s.completed_at),
        status: String(s.status),
        attempts: Number(s.attempts) || 0,
        groups: groupsOf(s.groups),
        landed: s.landed == null ? null : Number(s.landed),
        missing: s.missing == null ? null : Number(s.missing),
        errors: s.errors == null ? null : Number(s.errors),
        na: s.na == null ? null : Number(s.na),
        total: s.total == null ? null : Number(s.total),
        disagreements: s.disagreements == null ? null : Number(s.disagreements),
        keel: json<Record<string, unknown>>(s.keel_state),
        fields: json<Record<string, MergedField>>(s.fields),
        sources: bySnap.get(Number(s.id)) ?? [],
      })),
    };
  } catch {
    return { available: false, snapshots: [], once: null, lock: null, aPlus: null };
  }
}

export type CoverageReport = {
  hours: number;
  snapshots: { kind: string; count: number; done: number; partial: number; retrying: number; pending: number; avgLandedPct: number | null }[];
  sources: { source: string; calls: number; ok: number; error: number; avgLatencyMs: number | null; reasons: string[] }[];
  fields: { key: string; label: string; group: number; total: number; landed: number; missing: number; errors: number; na: number }[];
  once: { status: string; count: number; avgCalls: number | null }[];
  retryQueue: number;
};

export async function loadCoverage(db: AppDb, hours = 24): Promise<CoverageReport> {
  const since = `now() - interval '${Math.max(1, Math.min(168, Math.round(hours)))} hours'`;
  const snaps = asRows<Record<string, unknown>>(await db.execute(sql.raw(`SELECT kind, count(*)::int AS n,
      count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'partial')::int AS partial,
      count(*) FILTER (WHERE status = 'retrying')::int AS retrying, count(*) FILTER (WHERE status IN ('pending', 'running'))::int AS pending,
      avg(CASE WHEN total > 0 THEN landed::float8 / total * 100 END) AS pct
    FROM capture_snapshots WHERE created_at > ${since} GROUP BY kind ORDER BY kind`)));
  const sources = asRows<Record<string, unknown>>(await db.execute(sql.raw(`SELECT source, count(*)::int AS n,
      count(*) FILTER (WHERE status = 'ok')::int AS ok, count(*) FILTER (WHERE status = 'error')::int AS err,
      avg(latency_ms) AS lat,
      (SELECT jsonb_agg(x.reason) FROM (SELECT reason, count(*) c FROM capture_sources c2 WHERE c2.source = c.source AND c2.status = 'error' AND c2.fetched_at > ${since} GROUP BY reason ORDER BY c DESC LIMIT 3) x) AS reasons
    FROM capture_sources c WHERE fetched_at > ${since} GROUP BY source ORDER BY source`)));
  const fields = asRows<Record<string, unknown>>(await db.execute(sql.raw(`SELECT f.key, count(*)::int AS n,
      count(*) FILTER (WHERE f.value->>'st' = 'landed')::int AS landed, count(*) FILTER (WHERE f.value->>'st' = 'missing')::int AS missing,
      count(*) FILTER (WHERE f.value->>'st' = 'source_error')::int AS errors, count(*) FILTER (WHERE f.value->>'st' = 'n_a')::int AS na
    FROM capture_snapshots s, jsonb_each(s.fields) f WHERE s.created_at > ${since} AND s.fields IS NOT NULL GROUP BY f.key`)));
  const once = asRows<Record<string, unknown>>(await db.execute(sql.raw(`SELECT status, count(*)::int AS n, avg(NULLIF(calls, 0)) AS calls FROM capture_once WHERE created_at > ${since} GROUP BY status`)));
  const retry = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM capture_snapshots WHERE status IN ('retrying', 'pending', 'running')`));
  const byKey = new Map(fields.map((f) => [String(f.key), f]));
  const num = (v: unknown) => (v == null ? null : Math.round(Number(v) * 10) / 10);
  return {
    hours,
    snapshots: snaps.map((s) => ({ kind: String(s.kind), count: Number(s.n), done: Number(s.done), partial: Number(s.partial), retrying: Number(s.retrying), pending: Number(s.pending), avgLandedPct: num(s.pct) })),
    sources: sources.map((s) => ({ source: String(s.source), calls: Number(s.n), ok: Number(s.ok), error: Number(s.err), avgLatencyMs: num(s.lat), reasons: (json<string[]>(s.reasons) ?? []).filter(Boolean) })),
    fields: FIELDS.map((f) => {
      const r = byKey.get(f.key);
      return { key: f.key, label: f.label, group: f.group, total: Number(r?.n ?? 0), landed: Number(r?.landed ?? 0), missing: Number(r?.missing ?? 0), errors: Number(r?.errors ?? 0), na: Number(r?.na ?? 0) };
    }),
    once: once.map((o) => ({ status: String(o.status), count: Number(o.n), avgCalls: num(o.calls) })),
    retryQueue: Number(retry[0]?.n) || 0,
  };
}
