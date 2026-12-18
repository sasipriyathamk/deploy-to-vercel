import { loadHistory } from "@/lib/history/read";

export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";

function csvCell(input: string | number | boolean | null | undefined) {
  if (input == null) return "";
  // User-supplied token metadata must not turn into spreadsheet formulas.
  const text = String(input);
  const safe = typeof input === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export async function GET() {
  try {
    const data = await loadHistory();
    const fields = ["mint", "symbol", "origin", "locked_at_utc", "entry_confidence", "entry_mc_usd", "entry_price_usd", "entry_liquidity_usd", "qualifying", "milestone_known", "recorded_double", "hit_2x_at_utc", "peak_mc_usd", "peak_pct", "deepnets_status", "deepnets_timing", ...[1, 6, 24].flatMap(h => [`checkpoint_${h}h_eligible`, `checkpoint_${h}h_observed_at_utc`, `checkpoint_${h}h_return_pct`, `checkpoint_${h}h_basis`, `checkpoint_${h}h_milestone_known`, `checkpoint_${h}h_milestone_hit`])];
    const lines = [fields.join(",")];
    for (const row of data.rows) {
      const values = [row.mint, row.symbol, row.origin, row.lockedAt, row.confidence, row.entryMc, row.entryPrice, row.entryLiquidity, row.eligible, row.milestoneKnown, row.recordedDouble, row.hit2xAt, row.peakMc, row.peakPct, row.reviewStatus, row.reviewTiming, ...[1, 6, 24].flatMap(hours => {
        const point = row.checkpoints.find(c => c.hours === hours);
        return [point?.eligible, point?.at, point?.pct, point?.basis, point?.milestoneKnown, point?.milestoneHit];
      })];
      lines.push(values.map(csvCell).join(","));
    }
    return new Response("\uFEFF" + lines.join("\r\n"), { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="keel-historical-first-lock-evidence.csv"',
      "Cache-Control": "private, no-store",
    } });
  } catch {
    return new Response("Historical evidence is temporarily unavailable.", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
