/** Stored capture snapshots for one token, flattened to the fields shown on the token page. Neon only. */
import { current } from "./ownership.mjs";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";

type Db = Pick<AppDb, "execute">;
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";

export type SnapRow = {
  id: number;
  kind: string;
  at: number | null;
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

type F = Record<string, { v?: unknown } | undefined>;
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
  const captured = asDate(r.created_at)?.getTime() ?? asDate(r.completed_at)?.getTime();
  const ownership = current(g,g.at,captured ?? NaN);
  const gm = (key: string) => asNumber(g[key]);
  const rate = (key: string) => { const v = gm(key); return v == null ? null : v * 100; };
  return {
    id: Number(r.id),
    kind: String(r.kind),
    at: asDate(r.completed_at)?.getTime() ?? asDate(r.created_at)?.getTime() ?? null,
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
    volMc: mcap && volH1 != null && mcap > 0 ? volH1 / mcap : gm("volMcap"),
    mcap,
    volH1,
    graduated: typeof k.graduated === "boolean" ? k.graduated : null,
  };
}

/** Oldest first. Snapshots with no useful data at all are dropped. */
export async function loadSnapshots(db: Db, mint: string): Promise<SnapRow[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT id, kind, completed_at, created_at, status, fields, keel_state FROM capture_snapshots
    WHERE mint = ${mint} AND (completed_at IS NOT NULL) ORDER BY completed_at ASC, id ASC LIMIT 40`));
  return rows.map(snapFromRow).filter((s) => s.mcap != null || s.conf != null);
}
