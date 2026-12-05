/** Thesis DRAFT (7-field template). Copy-to-clipboard only: Keel never posts anything. Facts come from Keel data with a timestamp. */
import { compactUsd, fmtTime } from "@/lib/format";
import { BACKTEST } from "@/lib/callouts/group";
import type { CalloutRow } from "@/lib/callouts/load";

const dash = (v: number | null | undefined, f: (n: number) => string) => (v == null || !Number.isFinite(v) ? "n/a" : f(v));

export function draftThesis(r: CalloutRow, now = Date.now()): string {
  const sym = r.symbol ? `$${r.symbol.replace(/^\$/, "")}` : "this token";
  const mins = Math.max(0, Math.round((now - Date.parse(r.lockedAt)) / 60_000));
  const age = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  const hold = r.holders != null && r.holdersAtLock != null && r.holdersAtLock > 0 ? ` (${r.holders >= r.holdersAtLock ? "+" : ""}${r.holders - r.holdersAtLock} since lock)` : "";
  const late = (r.xNow ?? 0) >= 2 ? " Already 2x+ from lock, so this would be a late call." : "";
  const odds = r.group === "allowed" || r.group === "strong" ? `~${BACKTEST.allowed.dead}% of similar fresh-launch locks ended dead and ~${BACKTEST.allowed.hit50First}% hit -50% first (Keel backtest, n=${BACKTEST.allowed.n}).` : "Watch-type tokens tend to survive but rarely run (Keel backtest: ~4% reach 2x).";
  const lines = [
    `1) Narrative: ${sym}${r.name ? ` (${r.name})` : ""}. ${r.description ? `Token profile says: "${r.description}" (from token profile, verify). ` : ""}My take: <add one line>.`,
    `2) Why now: Keel flagged it at ${fmtTime(r.lockedAt)}, ${age} ago, at ${compactUsd(r.entryMcap)} mcap (confidence ${r.conf ?? "n/a"}, momentum ${r.momentumAtLock ?? "n/a"} at lock). Now ${compactUsd(r.curMcap)}${r.xNow != null ? ` (${r.xNow.toFixed(2)}x from lock)` : ""}, peak ${dash(r.xPeak, (x) => `${x.toFixed(2)}x`)}. Holders ${dash(r.holders, (x) => String(x))}${hold}, vol/mcap ${dash(r.volMc, (x) => x.toFixed(2))}, momentum now ${r.momentumNow ?? "n/a"}.${late}`,
    `3) Data points: liquidity ${compactUsd(r.liqUsd)}, top10 ${dash(r.top10, (x) => `${x.toFixed(0)}%`)}, bundler share ${dash(r.bundlerPct, (x) => `${x.toFixed(0)}%`)}, GMGN KOL wallets ${r.kol ?? "n/a"}, smart wallets ${r.smart ?? "n/a"} (lifetime buyers).${r.fomoTheses != null ? ` FOMO has ${r.fomoTheses} theses on it.` : ""}`,
    `4) Risk: fast and risky. Bundler share ${dash(r.bundlerPct, (x) => `${x.toFixed(0)}%`)}. ${odds}`,
    `5) Invalidation: out if it drops 40% from my entry, or momentum falls under 50 with holders flat for 30 minutes.`,
    `6) Exit plan: sell half at 1.5x, trail the rest 30% off the peak. I will post an update when I exit.`,
    `7) Disclosure: my position is about $<size>, bought around ${compactUsd(r.curMcap ?? r.entryMcap)} mcap. Not financial advice. Small size only.`,
    `Data: Keel, ${fmtTime(new Date(now).toISOString())}.`,
  ];
  return lines.join("\n\n").slice(0, 3000);
}
