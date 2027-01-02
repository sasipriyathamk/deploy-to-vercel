/** Stored capture snapshots for one token, flattened to the fields shown on the token page. Neon only. */
import { current } from "./ownership.mjs";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";

type Db = Pick<AppDb, "execute">;
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { istDateTime } from "./format";

export type SnapRow = {
  id: number;
  kind: string;
  at: number | null; // frozen Keel state timestamp
  dueAt: number | null;
  completedAt: number | null;
  marketAt: number | null; // source fetch time, not an exchange timestamp
  marketSource: string | null;
  availableAt: number | null; // conservative as-of boundary for the merged row
  status: string;
  conf: number | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  liq: number | null;
  holders: number | null;
  bundler: number | null;
  top10: number | null;
  insiders: number | null;
  dev: number | null;
  kol: number | null;
  smart: number | null;
  chgH1: number | null;
  volMc: number | null;
  mcap: number | null;
  volH1: number | null;
  graduated: boolean | null;
};

type F = Record<string, { v?: unknown; s?: string } | undefined>;
const fv = (f: F, k: string): number | null => asNumber(f[k]?.v);

export const SNAP_KIND_LABEL: Record<string, string> = {
  discovery: "Discovery", f15: "+15m", f60: "+1h", f360: "+6h", trigger: "Trigger", lock: "Lock",
};

export function snapFromRow(r: Record<string, unknown>): SnapRow {
  const f = (asJson<F>(r.fields) ?? {}) as F;
  const k = (asJson<Record<string, unknown>>(r.keel_state) ?? {}) as Record<string, unknown>;
  const g = (k.gmgn && typeof k.gmgn === "object" ? k.gmgn : {}) as Record<string, unknown>;
  const mcap = fv(f, "mcap_usd") ?? asNumber(k.mcap_usd);
  const volH1 = fv(f, "vol_h1") ?? asNumber(k.vol_h1);
  // Historical cards need evidence fresh at capture, never refreshed by a later attempt.
  const captured = asDate(k.at)?.getTime() ?? asDate(r.created_at)?.getTime() ?? null;
  const completedAt = asDate(r.completed_at)?.getTime() ?? null;
  const sourceTimes = asJson<Record<string,unknown>>(r.source_times) ?? {};
  const marketSource = fv(f,"mcap_usd") != null ? f.mcap_usd?.s ?? null : mcap != null ? "keel_state" : null;
  const marketAt = marketSource === "keel_state" ? asDate(k.mcap_at)?.getTime() ?? null :
    marketSource ? asDate(sourceTimes[marketSource])?.getTime() ?? null : null;
  const sourceAt = Object.values(sourceTimes).map(x=>asDate(x)?.getTime() ?? 0);
  // Never replay an early completion when later source retries changed the merged row.
  const hasUnstampedField = Object.values(f).some(x=>x?.v != null && (!x.s || !asDate(sourceTimes[x.s])));
  const availableAt = captured != null && completedAt != null && !hasUnstampedField
    ? Math.max(captured,completedAt,...sourceAt) : null;
  const ownership = current(g,g.at,captured ?? NaN);
  const gmFresh = asNumber(g.at) != null && captured != null && captured >= Number(g.at) && captured - Number(g.at) <= 120000;
  const gm = (key: string) => gmFresh ? asNumber(g[key]) : null;
  const rate = (key: string) => { const v = gm(key); return v == null ? null : v * 100; };
  return {
    id: Number(r.id),
    kind: String(r.kind),
    at: captured,
    dueAt: asDate(r.due_at)?.getTime() ?? null,
    completedAt, marketAt, marketSource, availableAt,
    status: String(r.status ?? ""),
    conf: asNumber(k.confidence),
    safety: gm("safety"),
    momentum: gm("momentum"),
    flow: gm("flow"),
    liq: fv(f, "liq_usd") ?? asNumber(k.liq_usd),
    holders: ownership.holders,
    bundler: fv(f, "bundler_pct") ?? rate("bundlerRate"),
    top10: ownership.top10,
    insiders: ownership.insiderPct,
    dev: fv(f, "dev_balance_pct") ?? rate("devHoldRate"),
    kol: fv(f, "renowned_count") ?? gm("renowned"),
    smart: fv(f, "smart_count") ?? gm("smartDegen"),
    chgH1: fv(f, "chg_h1") ?? asNumber(k.chg_h1),
    volMc: mcap && volH1 != null && mcap > 0 && marketSource != null && marketAt != null && (marketSource === "keel_state" ? fv(f,"vol_h1") == null : f.vol_h1?.s === marketSource) ? volH1 / mcap : null,
    mcap,
    volH1,
    graduated: typeof k.graduated === "boolean" ? k.graduated : null,
  };
}

/** Oldest first. Snapshots with no useful data at all are dropped. */
export async function loadSnapshots(db: Db, mint: string): Promise<SnapRow[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT s.id,s.kind,s.due_at,s.completed_at,s.created_at,s.status,s.fields,s.keel_state,
      COALESCE((SELECT jsonb_object_agg(c.source,c.fetched_at) FROM capture_sources c WHERE c.snapshot_id=s.id AND c.status='ok'),'{}'::jsonb)
      || COALESCE((SELECT jsonb_build_object('helius_once',o.captured_at) FROM capture_once o WHERE o.mint=s.mint AND o.status='done' AND o.captured_at IS NOT NULL AND 9=ANY(s.groups)),'{}'::jsonb) source_times
    FROM capture_snapshots s WHERE s.mint = ${mint} AND s.completed_at IS NOT NULL AND s.status<>'expired'
    ORDER BY s.created_at ASC,s.id ASC LIMIT 40`));
  return rows.map(snapFromRow).filter((s) => s.mcap != null || s.conf != null);
}

/** The scheduled checkpoint name is not proof that the quote arrived at that horizon. */
export function snapshotTiming(s: SnapRow): string {
  const timing = s.marketAt != null && s.dueAt != null ? Math.round((s.marketAt-s.dueAt)/60000) : null;
  return [s.status, "state "+(s.at != null ? istDateTime(s.at) : "time unknown"),
    s.mcap == null ? "MC unavailable" : "MC "+(s.marketAt != null ? istDateTime(s.marketAt) : "time unknown"),
    timing != null && /^f(15|60|360)$/.test(s.kind) ? (timing>=0 ? "+" : "")+timing+"m vs due" : null,
    s.marketSource ? "("+s.marketSource+")" : null].filter(Boolean).join(" · ");
}
