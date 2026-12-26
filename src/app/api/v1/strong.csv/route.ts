import { getDb } from "@/lib/db/index";
import { listStrongEntries, type StrongEntryRow } from "@/lib/v1/strong-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

const ist = (ms: number | null) =>
  ms == null ? "" : new Date(ms + 5.5 * 3600_000).toISOString().replace("T", " ").slice(0, 19);
const yn = (b: boolean | null) => (b == null ? "" : b ? "1" : "0");
const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

const COLS: [string, (r: StrongEntryRow) => unknown][] = [
  ["mint", (r) => r.mint],
  ["symbol", (r) => r.symbol],
  ["strong_time_ist", (r) => ist(r.strongAt)],
  ["lock_time_ist", (r) => ist(r.lockAt)],
  ["entry_mcap_usd", (r) => r.entryMcap],
  ["entry_liq_usd", (r) => r.entryLiq],
  ["combined_score", (r) => r.score],
  ["headline", (r) => r.headline],
  ["true_age_hours", (r) => r.trueAgeHours],
  ["true_age_source", (r) => r.trueAgeSource],
  ["run_phase", (r) => r.phase],
  ["leg_count", (r) => r.legs],
  ["drawdown_from_ath_pct", (r) => r.ddAth],
  ["drawdown_from_swing_high_pct", (r) => r.ddSwing],
  ["hours_since_ath", (r) => r.hoursSinceAth],
  ["keel_confidence", (r) => r.confidence],
  ["smart_wallet_count", (r) => r.smart],
  ["kol_count", (r) => r.kol],
  ["keel_safety", (r) => r.safety],
  ["keel_momentum", (r) => r.momentum],
  ["keel_flow", (r) => r.flow],
  ["volume_1h_usd", (r) => r.volume1h],
  ["holder_count", (r) => r.holders],
  ["dev_total_launches", (r) => r.devLaunches],
  ["dev_hold_pct", (r) => r.devHoldPct],
  ["dev_rugged_flag", (r) => yn(r.devRugged)],
  ["pushing_wallets", (r) => r.pushingWallets],
  ["max_multiple_after", (r) => (r.maxMultiple == null ? "" : r.maxMultiple.toFixed(3))],
  ["hit_1_5x", (r) => yn(r.hit15)],
  ["hit_2x", (r) => yn(r.hit2)],
  ["died", (r) => yn(r.died)],
  ["hours_to_peak", (r) => (r.hoursToPeak == null ? "" : r.hoursToPeak.toFixed(2))],
  ["last_mcap_usd", (r) => r.lastMcap],
  ["full_snapshot_json", (r) => JSON.stringify(r.snapshot ?? null)],
];

export async function GET() {
  try {
    const db = await getDb();
    const rows = await listStrongEntries(db, 5000);
    const lines = [COLS.map((c) => c[0]).join(",")];
    for (const r of rows) lines.push(COLS.map((c) => cell(c[1](r))).join(","));
    return new Response(lines.join("\n") + "\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="pipzo_v1_strong_entries.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return new Response(err instanceof Error ? err.message.slice(0, 200) : "error", { status: 500 });
  }
}
