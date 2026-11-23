/**
 * Paper-only signal rules. Pure functions, no IO. Every threshold lives in SIGNALS_CONFIG;
 * bump `version` whenever a number changes so each logged signal says which rules produced it.
 * Mark = market cap (fixed-supply tokens, so MC ratio == price ratio and avoids bad price feeds).
 */
import { CONVICTION_MIN_MCAP_USD, LATE_MCAP_USD, MAX_MCAP_USD } from "@/lib/market-bands";

export const SIGNALS_CONFIG = {
  version: "sig-v1",
  startBankUsd: 100,
  baseSizeUsd: 10,
  bands: { sweetMinMcap: 30_000, sweetMaxMcap: 60_000, lateMinMcap: LATE_MCAP_USD, convictionMinMcap: CONVICTION_MIN_MCAP_USD, maxMcap: MAX_MCAP_USD },
  buy: { minConfidence: 80, freshLockMinutes: 30, maxOffPeakPct: 40, gmgnMaxAgeMinutes: 30, minBuys1h: 1 },
  danger: { rugRatio: 0.3, bundlerRate: 0.2, insiderRate: 0.2, devHoldRate: 0.1, top10Rate: 0.5 },
  takePartial: { gainPct: 50, sweetGainPct: 80, lateGainPct: 30, fraction: 0.5 },
  exit: { trailPct: 35, lateTrailPct: 20, minConfidence: 72, stopPct: -35, holdConfidence: 77, holdPullbackPct: 30 },
  reentry: { minConfidence: 80, nearHighPct: 15, bounceFromLowPct: 25, maxEntriesPer24h: 2, cooldownMinutes: 10 },
} as const;

export type SignalsConfig = typeof SIGNALS_CONFIG;
export type SignalType = "BUY" | "TAKE_PARTIAL" | "EXIT" | "REENTRY";
export type Band = "sweet" | "late" | "early" | "conviction";

export type GmgnLite = {
  honeypot?: boolean | null;
  rugRatio?: number | null;
  bundlerRate?: number | null;
  insiderRate?: number | null;
  devHoldRate?: number | null;
  top10Rate?: number | null;
  buys1h?: number | null;
  swaps1h?: number | null;
};

export function bandFor(entryMcap: number, cfg: SignalsConfig = SIGNALS_CONFIG): Band {
  if (entryMcap > cfg.bands.maxMcap) return "late";
  if (entryMcap >= cfg.bands.convictionMinMcap) return "conviction";
  if (entryMcap >= cfg.bands.lateMinMcap) return "late";
  if (entryMcap >= cfg.bands.sweetMinMcap && entryMcap <= cfg.bands.sweetMaxMcap) return "sweet";
  return "early";
}

function lateLike(band: Band): boolean {
  return band === "late" || band === "conviction";
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

/** Danger labels from the last GMGN snapshot the pipeline already stored. Unknown fields never trigger. */
export function dangerLabels(g: GmgnLite | null, cfg: SignalsConfig = SIGNALS_CONFIG): string[] {
  if (!g) return [];
  const d = cfg.danger;
  const out: string[] = [];
  if (g.honeypot) out.push("honeypot");
  if (g.rugRatio != null && g.rugRatio >= d.rugRatio) out.push(`rug ${pct(g.rugRatio)}`);
  if (g.bundlerRate != null && g.bundlerRate >= d.bundlerRate) out.push(`bundler ${pct(g.bundlerRate)}`);
  if (g.insiderRate != null && g.insiderRate >= d.insiderRate) out.push(`insider ${pct(g.insiderRate)}`);
  if (g.devHoldRate != null && g.devHoldRate >= d.devHoldRate) out.push(`dev ${pct(g.devHoldRate)}`);
  if (g.top10Rate != null && g.top10Rate >= d.top10Rate) out.push(`top10 ${pct(g.top10Rate)}`);
  return out;
}

export type BuyInput = {
  confidence: number | null;
  mcap: number | null;
  lockPeakMcap: number | null;
  gmgn: GmgnLite | null;
  gmgnAgeMinutes: number | null;
};

export type Decision = { ok: true; reason: string } | { ok: false; reason: string };

export function decideBuy(i: BuyInput, cfg: SignalsConfig = SIGNALS_CONFIG): Decision {
  const b = cfg.buy;
  if (i.confidence == null || i.confidence < b.minConfidence) return { ok: false, reason: `confidence ${i.confidence ?? "?"} < ${b.minConfidence}` };
  if (!i.mcap || i.mcap <= 0) return { ok: false, reason: "no market cap" };
  if (i.mcap > cfg.bands.maxMcap) return { ok: false, reason: "market cap over $50M cap" };
  if (!i.gmgn || i.gmgnAgeMinutes == null || i.gmgnAgeMinutes > b.gmgnMaxAgeMinutes) return { ok: false, reason: "no fresh GMGN safety snapshot" };
  const danger = dangerLabels(i.gmgn, cfg);
  if (danger.length) return { ok: false, reason: `danger: ${danger.join(", ")}` };
  const activity = i.gmgn.buys1h ?? i.gmgn.swaps1h;
  if (activity != null && activity < b.minBuys1h) return { ok: false, reason: "momentum dead (no buys in 1h)" };
  const offPeak = i.lockPeakMcap && i.lockPeakMcap > 0 ? (1 - i.mcap / i.lockPeakMcap) * 100 : 0;
  if (offPeak > b.maxOffPeakPct) return { ok: false, reason: `already ${offPeak.toFixed(0)}% off peak` };
  return { ok: true, reason: `conf ${i.confidence} lock, no danger labels, ${offPeak.toFixed(0)}% off peak` };
}

export type OpenInput = {
  entryMcap: number;
  peakMcap: number;
  mcap: number;
  confidence: number | null;
  partialTaken: boolean;
  gmgn: GmgnLite | null;
};

export type OpenDecision =
  | { type: "HOLD"; reason: string }
  | { type: "TAKE_PARTIAL"; reason: string; fraction: number }
  | { type: "EXIT"; reason: string };

/** Exit checks first (risk), then the partial take. Peak must already include the current mark. */
export function decideOpen(i: OpenInput, cfg: SignalsConfig = SIGNALS_CONFIG): OpenDecision {
  const e = cfg.exit;
  const band = bandFor(i.entryMcap, cfg);
  const gain = (i.mcap / i.entryMcap - 1) * 100;
  const dd = i.peakMcap > 0 ? (1 - i.mcap / i.peakMcap) * 100 : 0;
  const danger = dangerLabels(i.gmgn, cfg);
  if (danger.length) return { type: "EXIT", reason: `danger label appeared: ${danger.join(", ")}` };
  if (gain <= e.stopPct) return { type: "EXIT", reason: `stop: ${gain.toFixed(1)}% from entry (≤ ${e.stopPct}%)` };
  if (i.confidence != null && i.confidence < e.minConfidence) return { type: "EXIT", reason: `confidence ${i.confidence} < ${e.minConfidence}` };
  const trail = lateLike(band) ? e.lateTrailPct : e.trailPct;
  if (dd > trail) return { type: "EXIT", reason: `trail: ${dd.toFixed(1)}% off post-entry peak (> ${trail}%${lateLike(band) ? ", high-MC band" : ""})` };
  if (!lateLike(band) && dd > e.holdPullbackPct && (i.confidence == null || i.confidence < e.holdConfidence)) {
    return { type: "EXIT", reason: `pullback ${dd.toFixed(1)}% > ${e.holdPullbackPct}% with confidence ${i.confidence ?? "?"} < ${e.holdConfidence}` };
  }
  if (!i.partialTaken) {
    const t = cfg.takePartial;
    const target = band === "sweet" ? t.sweetGainPct : lateLike(band) ? t.lateGainPct : t.gainPct;
    if (gain >= target) return { type: "TAKE_PARTIAL", reason: `+${gain.toFixed(1)}% ≥ +${target}% (${band} band)`, fraction: t.fraction };
  }
  return { type: "HOLD", reason: dd > 0 ? `cooldown ${dd.toFixed(1)}% off peak, conf ${i.confidence ?? "?"}` : "at peak" };
}

export type ReentryInput = {
  confidence: number | null;
  mcap: number;
  postExitHigh: number;
  postExitLow: number;
  minutesSinceExit: number;
  entries24h: number;
  gmgn: GmgnLite | null;
};

export function decideReentry(i: ReentryInput, cfg: SignalsConfig = SIGNALS_CONFIG): Decision {
  const r = cfg.reentry;
  if (i.entries24h >= r.maxEntriesPer24h) return { ok: false, reason: "max entries in 24h" };
  if (i.minutesSinceExit < r.cooldownMinutes) return { ok: false, reason: "cooldown" };
  if (i.confidence == null || i.confidence < r.minConfidence) return { ok: false, reason: `confidence ${i.confidence ?? "?"} < ${r.minConfidence}` };
  const danger = dangerLabels(i.gmgn, cfg);
  if (danger.length) return { ok: false, reason: `danger: ${danger.join(", ")}` };
  const nearHigh = i.postExitHigh > 0 && i.mcap >= i.postExitHigh * (1 - r.nearHighPct / 100);
  const bounce = i.postExitLow > 0 ? (i.mcap / i.postExitLow - 1) * 100 : 0;
  if (!nearHigh && bounce < r.bounceFromLowPct) return { ok: false, reason: "not recovered" };
  return {
    ok: true,
    reason: `conf back to ${i.confidence}, ${nearHigh ? `within ${r.nearHighPct}% of post-exit high` : `bounced ${bounce.toFixed(0)}% off post-exit low`}`,
  };
}
