/**
 * Pipzo V1 Run-State Model.
 * Counts pump legs and classifies current transition phase from chronological mcap snapshots.
 *
 * Leg definition (backtested on 1,123 historical Keel locks / 71,410 snapshots):
 * - Starts on Leg 1 tracking swing high.
 * - Pullback confirmed when mcap drops >= 25% from swing high -> tracks swing low.
 * - New leg confirmed when mcap rallies >= +35% from that swing low -> legCount += 1.
 */
import type { V1RunPhase, V1RunState } from "./types";

export type McapPoint = { tsMs: number; mcap: number };

export const PHASE_LABEL: Record<V1RunPhase, string> = {
  early_first_leg: "Early / 1st Leg",
  pullback_dip: "Pullback / Dip",
  reclaim: "Reclaim",
  new_high: "New High",
  distribution: "Distribution",
  dead_bleeding: "Dead / Bleeding",
  insufficient_data: "No History Yet",
};

function fmtHours(h: number | null): string {
  if (h == null || !Number.isFinite(h)) return "—";
  if (h < 1) return Math.max(1, Math.round(h * 60)) + "m";
  if (h < 48) return h.toFixed(1) + "h";
  return (h / 24).toFixed(1) + "d";
}

export function computeV1RunState(points: McapPoint[], nowMs = Date.now()): V1RunState {
  const valid = points
    .filter((p) => Number.isFinite(p.tsMs) && Number.isFinite(p.mcap) && p.mcap > 0)
    .sort((a, b) => a.tsMs - b.tsMs);

  if (valid.length === 0) {
    return {
      legCount: 0,
      phase: "insufficient_data",
      phaseLabel: PHASE_LABEL.insufficient_data,
      athMcap: null,
      athAt: null,
      currentMcap: null,
      drawdownFromAthPct: null,
      lastSwingHigh: null,
      drawdownFromSwingHighPct: null,
      hoursSinceAth: null,
      snapshotCount: 0,
      summary: "Fresh token — waiting for snapshot history",
    };
  }

  let athMcap = valid[0].mcap;
  let athAt = valid[0].tsMs;
  for (const p of valid) {
    if (p.mcap > athMcap) {
      athMcap = p.mcap;
      athAt = p.tsMs;
    }
  }

  const cur = valid[valid.length - 1];
  const currentMcap = cur.mcap;
  const refNow = Math.max(nowMs, cur.tsMs);
  const drawdownFromAthPct = athMcap > 0 ? Math.max(0, ((athMcap - currentMcap) / athMcap) * 100) : 0;
  const hoursSinceAth = Math.max(0, (refNow - athAt) / 3_600_000);

  let legCount = 1;
  let state: "up" | "dip" = "up";
  let swingHigh = valid[0].mcap;
  let swingLow = valid[0].mcap;
  let lastConfirmedSwingHigh = valid[0].mcap;

  for (let i = 1; i < valid.length; i++) {
    const m = valid[i].mcap;
    if (state === "up") {
      if (m > swingHigh) {
        swingHigh = m;
        lastConfirmedSwingHigh = m;
      } else if (m <= swingHigh * 0.75) {
        state = "dip";
        swingLow = m;
        lastConfirmedSwingHigh = swingHigh;
      }
    } else {
      if (m < swingLow) {
        swingLow = m;
      } else if (m >= swingLow * 1.35) {
        legCount += 1;
        state = "up";
        swingHigh = m;
        lastConfirmedSwingHigh = m;
      }
    }
  }

  const drawdownFromSwingHighPct =
    lastConfirmedSwingHigh > 0
      ? Math.max(0, ((lastConfirmedSwingHigh - currentMcap) / lastConfirmedSwingHigh) * 100)
      : 0;
  const bounceFromSwingLowPct = swingLow > 0 ? ((currentMcap - swingLow) / swingLow) * 100 : 0;

  let phase: V1RunPhase;
  if (currentMcap < 5_000 || (drawdownFromAthPct >= 75 && bounceFromSwingLowPct < 25)) {
    phase = "dead_bleeding";
  } else if (drawdownFromAthPct <= 5 && legCount >= 2) {
    phase = "new_high";
  } else if (legCount >= 2 && drawdownFromAthPct >= 35 && state === "dip") {
    phase = "distribution";
  } else if (state === "up" && legCount >= 2 && drawdownFromAthPct > 5 && drawdownFromAthPct < 55) {
    phase = "reclaim";
  } else if (state === "dip" && drawdownFromSwingHighPct >= 20) {
    phase = "pullback_dip";
  } else {
    phase = "early_first_leg";
  }

  const ddStr = "-" + Math.round(drawdownFromAthPct) + "% from ATH";
  const legStr = legCount === 1 ? "1st leg" : legCount === 2 ? "2nd leg" : legCount === 3 ? "3rd leg" : legCount + "th leg";
  const summary = `${legStr} · ${PHASE_LABEL[phase]} · ${ddStr} · ${fmtHours(hoursSinceAth)} since high`;

  return {
    legCount,
    phase,
    phaseLabel: PHASE_LABEL[phase],
    athMcap,
    athAt,
    currentMcap,
    drawdownFromAthPct: Math.round(drawdownFromAthPct * 10) / 10,
    lastSwingHigh: lastConfirmedSwingHigh,
    drawdownFromSwingHighPct: Math.round(drawdownFromSwingHighPct * 10) / 10,
    hoursSinceAth: Math.round(hoursSinceAth * 10) / 10,
    snapshotCount: valid.length,
    summary,
  };
}
