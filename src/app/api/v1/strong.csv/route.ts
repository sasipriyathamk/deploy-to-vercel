import { getDb } from "@/lib/db/index";
import { listStrongArchivePage, type StrongEntryRow } from "@/lib/v1/strong-entries";

import {archiveCsvCell,archiveBool} from "@/lib/ui/legacy-archive-csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

const ist = (ms: number | null) =>
  ms == null ? "" : new Date(ms + 5.5 * 3600_000).toISOString().replace("T", " ").slice(0, 19);
const COLS: [string, (r: StrongEntryRow) => unknown][] = [
  ["mint", (r) => r.mint],
  ["symbol", (r) => r.symbol],
  ["historical_strong_time_ist", (r) => ist(r.strongAt)],
  ["lock_time_ist", (r) => ist(r.lockAt)],
  ["entry_mcap_usd", (r) => r.entryMcap],
  ["entry_liq_usd", (r) => r.entryLiq],
  ["historical_combined_score", (r) => r.score],
  ["headline", (r) => r.headline],
  ["true_age_hours", (r) => r.trueAgeHours],
  ["true_age_source", (r) => r.trueAgeSource],
  ["legacy_run_phase", (r) => r.phase],
  ["leg_count", (r) => r.legs],
  ["drawdown_from_ath_pct", (r) => r.ddAth],
  ["drawdown_from_swing_high_pct", (r) => r.ddSwing],
  ["hours_since_ath", (r) => r.hoursSinceAth],
  ["keel_confidence", (r) => r.confidence],
  ["legacy_intel_smart_wallet_count", (r) => r.smart],
  ["kol_count", (r) => r.kol],
  ["keel_safety", (r) => r.safety],
  ["keel_momentum", (r) => r.momentum],
  ["keel_flow", (r) => r.flow],
  ["volume_1h_usd", (r) => r.volume1h],
  ["holder_count", (r) => r.holders],
  ["dev_total_launches", (r) => r.devLaunches],
  ["dev_hold_pct", (r) => r.devHoldPct],
  ["dev_rugged_flag", (r) => archiveBool(r.devRugged)],
  ["legacy_selected_wallet_labels", (r) => r.pushingWallets],
  ["legacy_observed_max_multiple_after_unvalidated", (r) => (r.maxMultiple == null ? "" : Number(r.maxMultiple.toFixed(3)))],
  ["legacy_hit_1_5x_unvalidated", (r) => archiveBool(r.hit15)],
  ["legacy_hit_2x_unvalidated", (r) => archiveBool(r.hit2)],
  ["legacy_died_unvalidated", (r) => archiveBool(r.died)],
  ["hours_to_peak", (r) => (r.hoursToPeak == null ? "" : Number(r.hoursToPeak.toFixed(2)))],
  ["last_mcap_usd", (r) => r.lastMcap],
  ["legacy_outcome_updated_ist", (r) => ist(r.outcomeUpdatedAt)],
];

export async function GET() {
  try {
    const db = await getDb();
    const {entries,scope} = await listStrongArchivePage(db, 5000);
    const scopeCells = [scope.basis, new Date(scope.asOf).toISOString(), scope.limit, scope.count, scope.capped];
    const lines = [["archive_basis","export_asof_utc","export_limit","exported_rows","export_capped",...COLS.map((c)=>c[0])].join(",")];
    for (const r of entries) lines.push([...scopeCells,...COLS.map((c)=>c[1](r))].map(archiveCsvCell).join(","));
    return new Response(lines.join("\n") + "\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="pipzo_v1_strong_entries.csv"',
        "Cache-Control": "no-store",
        "X-Archive-Limit": String(scope.limit),
        "X-Archive-Count": String(scope.count),
        "X-Archive-Capped": String(scope.capped),
        "X-Archive-Basis": scope.basis,
        "X-Archive-AsOf": new Date(scope.asOf).toISOString(),
      },
    });
  } catch (err) {
    return new Response("Historical STRONG archive unavailable", { status: 503, headers: {"Cache-Control":"no-store"} });
  }
}
