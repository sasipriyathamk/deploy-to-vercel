/**
 * Age archetype, volume wake-up, wallet conviction, two-sided flow,
 * and compact lifecycle memory. Pure functions only — no DB, no RPC.
 */

export const FRESH_HOURS = 24;
export const YOUNG_DAYS = 30;
export const WAKEUP_X = 5;
export const NEW_PEAK_PCT = 15;
export const DIP_CONF_PTS = 8;
export const DIP_MCAP_PCT = 25;
export const RECOVERY_CONF_PTS = 6;
export const DEAD_DRAWDOWN_PCT = 75;
export const DEAD_MC_USD = 5_000;
export const PROBE_SOL = 0.3;
export const CONVICTION_SOL = 2;

export type Archetype = "fresh" | "young" | "revival" | "unknown";
export type Stage = "watching" | "active" | "cooling" | "survived_dip" | "dead";
export type MilestoneKind = "first_seen" | "conf80_lock" | "new_peak" | "dip" | "recovery" | "dead";
export type WalletConviction = "probe" | "normal" | "conviction" | "unknown";
export type WalletHold = "holding" | "sold" | "unknown";
export type FlowTag = "two_sided" | "one_sided" | "sell_pressure" | "unknown";

export type Milestone = {
  kind: MilestoneKind;
  at: string;
  confidence: number | null;
  mcapUsd: number | null;
  note: string | null;
};

export type LifeCursor = {
  lastConfidence: number | null;
  lastMcap: number | null;
  inDip: boolean;
  dipFloorConf: number | null;
  dipFloorMcap: number | null;
  dipDrawdownPct: number | null;
};

export type LifeState = {
  archetype: Archetype;
  ageHours: number | null;
  lifecycleStage: Stage;
  waveCount: number;
  dipRecoveries: number;
  maxDrawdownSurvivedPct: number | null;
  peakMc: number | null;
  peakAt: string | null;
  timeToPeakMinutes: number | null;
  drawdownFromPeakPct: number | null;
  endedAt: string | null;
  volWakeupX: number | null;
  volWakeup: boolean;
  walletConviction: WalletConviction;
  walletHold: WalletHold;
  sniperBuySol: number | null;
  flow: FlowTag;
  thesis: string;
  milestones: Milestone[];
  cursor: LifeCursor;
  recentVolM5: number[];
};

export type LifeObs = {
  now: Date;
  /** Pair / token creation time only. Never use first-seen as a substitute. */
  createdAt: Date | null;
  firstSeenAt: Date | null;
  lockedAt: Date | null;
  lockEntryMcap: number | null;
  lockEntryConf: number | null;
  confidence: number | null;
  mcapUsd: number | null;
  peakMcapUsd: number | null;
  peakAt: Date | null;
  volH1: number | null;
  volH24: number | null;
  volM5: number | null;
  buysM5: number | null;
  sellsM5: number | null;
  buysH1: number | null;
  sellsH1: number | null;
  sniperBuySol: number | null;
  sniperStillHolding: boolean | null;
  /** Latest tracked-wallet buy (raw_events). Used only to re-awaken a dead token. */
  latestWalletBuyAt?: Date | null;
};

const emptyCursor = (): LifeCursor => ({
  lastConfidence: null,
  lastMcap: null,
  inDip: false,
  dipFloorConf: null,
  dipFloorMcap: null,
  dipDrawdownPct: null,
});

export function emptyLifeState(): LifeState {
  return {
    archetype: "unknown",
    ageHours: null,
    lifecycleStage: "watching",
    waveCount: 0,
    dipRecoveries: 0,
    maxDrawdownSurvivedPct: null,
    peakMc: null,
    peakAt: null,
    timeToPeakMinutes: null,
    drawdownFromPeakPct: null,
    endedAt: null,
    volWakeupX: null,
    volWakeup: false,
    walletConviction: "unknown",
    walletHold: "unknown",
    sniperBuySol: null,
    flow: "unknown",
    thesis: "",
    milestones: [],
    cursor: emptyCursor(),
    recentVolM5: [],
  };
}

export function ageHoursAt(createdAt: Date | null, now: Date): number | null {
  if (!createdAt) return null;
  const ms = now.getTime() - createdAt.getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms / 3_600_000;
}

export function classifyArchetype(createdAt: Date | null, now: Date): { archetype: Archetype; ageHours: number | null } {
  const ageHours = ageHoursAt(createdAt, now);
  if (ageHours == null) return { archetype: "unknown", ageHours: null };
  if (ageHours < FRESH_HOURS) return { archetype: "fresh", ageHours };
  if (ageHours < YOUNG_DAYS * 24) return { archetype: "young", ageHours };
  return { archetype: "revival", ageHours };
}

/** 1h volume vs the 24h hourly average. Null if either leg is missing or 24h volume is too thin to trust. */
export function volumeWakeupX(volH1: number | null, volH24: number | null): number | null {
  if (volH1 == null || volH24 == null || !(volH24 >= 1_000) || !(volH1 >= 0)) return null;
  return volH1 / (volH24 / 24);
}

export function walletConviction(sol: number | null): WalletConviction {
  if (sol == null || !Number.isFinite(sol) || sol < 0) return "unknown";
  if (sol < PROBE_SOL) return "probe";
  if (sol < CONVICTION_SOL) return "normal";
  return "conviction";
}

export function walletHold(stillHolding: boolean | null): WalletHold {
  if (stillHolding == null) return "unknown";
  return stillHolding ? "holding" : "sold";
}

export function flowTag(
  buysM5: number | null,
  sellsM5: number | null,
  buysH1: number | null,
  sellsH1: number | null,
): FlowTag {
  const buys = (buysH1 ?? 0) + (buysM5 ?? 0);
  const sells = (sellsH1 ?? 0) + (sellsM5 ?? 0);
  const windowed = (buysH1 != null && sellsH1 != null) ? { buys: buysH1, sells: sellsH1 } : (buysM5 != null && sellsM5 != null) ? { buys: buysM5, sells: sellsM5 } : null;
  const b = windowed?.buys ?? buys;
  const s = windowed?.sells ?? sells;
  if (windowed == null && buys === 0 && sells === 0) return "unknown";
  const total = b + s;
  if (total < 4) return "one_sided";
  if (s > b * 1.4 && s >= 5) return "sell_pressure";
  if (b > 0 && s > 0 && Math.min(b, s) / Math.max(b, s) >= 0.3) return "two_sided";
  return "one_sided";
}

export function drawdownPct(current: number | null, peak: number | null): number | null {
  if (current == null || peak == null || !(peak > 0) || !(current >= 0)) return null;
  return Math.max(0, (1 - current / Math.max(peak, current)) * 100);
}

function lowVolume(obs: LifeObs): boolean {
  const h1 = obs.volH1;
  const m5 = obs.volM5;
  const tx = (obs.buysM5 ?? 0) + (obs.sellsM5 ?? 0);
  if (h1 == null && m5 == null) return false;
  if (h1 != null && h1 < 500) return true;
  if (m5 != null && m5 < 50 && tx <= 2) return true;
  return false;
}

function iso(d: Date): string {
  return d.toISOString();
}

function push(ms: Milestone[], row: Milestone): Milestone[] {
  const last = ms[ms.length - 1];
  if (last && last.kind === row.kind && last.at === row.at) return ms;
  return [...ms, row];
}

const KIND_ORDER: Record<MilestoneKind, number> = {
  first_seen: 0,
  conf80_lock: 1,
  new_peak: 2,
  dip: 3,
  recovery: 4,
  dead: 5,
};

/** Oldest → newest. Same-timestamp ties keep a stable lifecycle order. */
export function sortMilestones(milestones: Milestone[]): Milestone[] {
  return [...milestones].sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    const na = Number.isFinite(ta) ? ta : 0;
    const nb = Number.isFinite(tb) ? tb : 0;
    if (na !== nb) return na - nb;
    return (KIND_ORDER[a.kind] ?? 99) - (KIND_ORDER[b.kind] ?? 99);
  });
}


function timeToPeakMinutes(start: Date | null, peakAt: string | null): number | null {
  if (!start || !peakAt) return null;
  const mins = (new Date(peakAt).getTime() - start.getTime()) / 60_000;
  return Number.isFinite(mins) && mins >= 0 ? Math.round(mins) : null;
}

export function archetypeLabel(archetype: Archetype, ageHours: number | null): string {
  if (archetype === "unknown") return "Age unknown";
  if (ageHours == null) return archetype === "fresh" ? "Fresh" : archetype === "young" ? "Young" : "Revival";
  if (archetype === "fresh") {
    if (ageHours < 1) return `Fresh ${Math.max(1, Math.round(ageHours * 60))}m`;
    return `Fresh ${Math.max(1, Math.round(ageHours))}h`;
  }
  const days = Math.max(1, Math.round(ageHours / 24));
  if (archetype === "young") return `Young ${days}d`;
  return `Revival ${days}d`;
}

export function stageLabel(stage: Stage, waveCount: number): string {
  if (stage === "survived_dip") return waveCount > 1 ? `Survived dip · W${waveCount}` : "Survived dip";
  if (stage === "active") return "Active";
  if (stage === "cooling") return "Cooling";
  if (stage === "dead") return "Dead";
  return "Watching";
}

/** Neutral size label only — no Probe/Normal/Conviction judgement on the source wallet. */
export function convictionLabel(_v: WalletConviction, sol: number | null): string {
  if (sol != null && Number.isFinite(sol)) return `${sol < 10 ? sol.toFixed(2) : sol.toFixed(1)} SOL`;
  return "Size unknown";
}

export function holdLabel(h: WalletHold): string {
  if (h === "holding") return "still holding";
  if (h === "sold") return "sold";
  return "hold unknown";
}

export function flowLabel(f: FlowTag): string {
  if (f === "two_sided") return "Two-sided";
  if (f === "sell_pressure") return "Sell pressure";
  if (f === "one_sided") return "One-sided / thin";
  return "Flow unknown";
}

export function cardThesis(s: Pick<LifeState, "sniperBuySol" | "walletHold" | "flow" | "volWakeup" | "volWakeupX">): string {
  const parts: string[] = [];
  if (s.sniperBuySol != null && Number.isFinite(s.sniperBuySol)) {
    parts.push(`Knee ${s.sniperBuySol < 10 ? s.sniperBuySol.toFixed(2) : s.sniperBuySol.toFixed(1)} SOL`);
  }
  if (s.walletHold === "holding") parts.push("Holding");
  else if (s.walletHold === "sold") parts.push("Sold");
  if (s.flow === "two_sided") parts.push("Two-sided");
  else if (s.flow === "one_sided") parts.push("One-sided / thin");
  else if (s.flow === "sell_pressure") parts.push("Sell pressure");
  if (s.volWakeup && s.volWakeupX != null) {
    parts.push(`${s.volWakeupX >= 10 ? Math.round(s.volWakeupX) : s.volWakeupX.toFixed(1)}× vol wake-up`);
  }
  return parts.join(" · ");
}

export function buildThesis(s: LifeState): string {
  const parts = [archetypeLabel(s.archetype, s.ageHours)];
  if (s.volWakeup && s.volWakeupX != null) parts.push(`${s.volWakeupX >= 10 ? Math.round(s.volWakeupX) : s.volWakeupX.toFixed(1)}× vol wake-up`);
  if (s.sniperBuySol != null || s.walletHold !== "unknown") {
    const size = s.sniperBuySol != null && Number.isFinite(s.sniperBuySol)
      ? `Knee ${s.sniperBuySol < 10 ? s.sniperBuySol.toFixed(2) : s.sniperBuySol.toFixed(1)} SOL`
      : "Knee";
    parts.push(`${size} ${holdLabel(s.walletHold)}`.replace(/\s+/g, " ").trim());
  }
  if (s.flow !== "unknown") parts.push(flowLabel(s.flow));
  if (s.lifecycleStage !== "watching") parts.push(stageLabel(s.lifecycleStage, s.waveCount));
  return parts.join(" · ");
}

function decideStage(s: Pick<LifeState, "endedAt" | "dipRecoveries" | "drawdownFromPeakPct" | "lifecycleStage">, locked: boolean, conf: number | null, deadNow: boolean, waking = false): Stage {
  if (deadNow && !waking) return "dead";
  if (!waking && s.endedAt && (s.drawdownFromPeakPct ?? 0) >= DEAD_DRAWDOWN_PCT - 5 && (conf == null || conf < 80)) return "dead";
  if (s.dipRecoveries > 0 && (s.drawdownFromPeakPct == null || s.drawdownFromPeakPct < 50 || (conf != null && conf >= 80))) return "survived_dip";
  if ((s.drawdownFromPeakPct ?? 0) >= DIP_MCAP_PCT) return "cooling";
  if (locked || (conf != null && conf >= 80)) return "active";
  return "watching";
}

export function lastDeadAt(ms: Milestone[]): string | null {
  const dead = sortMilestones(ms).filter((m) => m.kind === "dead");
  return dead.length ? dead[dead.length - 1]!.at : null;
}

function recoveredAfterDead(ms: Milestone[], deadAt: string | null): boolean {
  if (!deadAt) return false;
  const t = Date.parse(deadAt);
  if (!Number.isFinite(t)) return false;
  return ms.some((m) => m.kind === "recovery" && Date.parse(m.at) > t);
}

function canAddDead(ms: Milestone[]): boolean {
  const at = lastDeadAt(ms);
  return !at || recoveredAfterDead(ms, at);
}

function pushVol(recent: number[], vol: number | null): number[] {
  if (vol == null || !Number.isFinite(vol) || vol < 0) return recent;
  const last = recent[recent.length - 1];
  if (last != null && Math.abs(last - vol) < 1e-9) return recent;
  return [...recent, vol].slice(-4);
}

export function isBelowDeadMc(mc: number | null | undefined): boolean {
  return mc != null && Number.isFinite(mc) && mc < DEAD_MC_USD;
}

export function applyObservation(prev: LifeState | null, obs: LifeObs): LifeState {
  const now = obs.now;
  const at = iso(now);
  const base = prev ?? emptyLifeState();
  const { archetype, ageHours } = classifyArchetype(obs.createdAt, now);
  const wakeup = volumeWakeupX(obs.volH1, obs.volH24);
  const conviction = walletConviction(obs.sniperBuySol);
  const hold = walletHold(obs.sniperStillHolding);
  const flow = flowTag(obs.buysM5, obs.sellsM5, obs.buysH1, obs.sellsH1);

  let milestones = base.milestones;
  let cursor = { ...base.cursor };
  let peakMc = base.peakMc;
  let peakAt = base.peakAt;
  let waveCount = base.waveCount;
  let dipRecoveries = base.dipRecoveries;
  let maxDrawdownSurvivedPct = base.maxDrawdownSurvivedPct;
  let endedAt = base.endedAt;

  if (obs.firstSeenAt && !milestones.some((m) => m.kind === "first_seen")) {
    milestones = push(milestones, {
      kind: "first_seen",
      at: iso(obs.firstSeenAt),
      confidence: null,
      mcapUsd: null,
      note: "First seen by Keel",
    });
  }
  const lockReached = Boolean(obs.lockedAt && obs.now.getTime() + 1000 >= obs.lockedAt.getTime());
  if (obs.lockedAt && lockReached && !milestones.some((m) => m.kind === "conf80_lock")) {
    milestones = push(milestones, {
      kind: "conf80_lock",
      at: iso(obs.lockedAt),
      confidence: obs.lockEntryConf,
      mcapUsd: obs.lockEntryMcap,
      note: obs.lockEntryConf != null ? `Locked at conf ${obs.lockEntryConf}` : "Conf80 lock",
    });
    if (waveCount < 1) waveCount = 1;
    if (obs.lockEntryMcap != null && (peakMc == null || obs.lockEntryMcap > peakMc)) {
      peakMc = obs.lockEntryMcap;
      peakAt = iso(obs.lockedAt);
    }
  }

  // Never accept a peak that hasn't printed yet at this tick (blocks future-ATH leaks during replay).
  const printedPeak = obs.peakMcapUsd != null && obs.peakMcapUsd > 0 && (
    obs.mcapUsd == null || obs.peakMcapUsd <= obs.mcapUsd * 1.01
  ) ? obs.peakMcapUsd : null;
  const observedPeak = [peakMc, printedPeak, obs.mcapUsd].filter((n): n is number => n != null && n > 0);
  const nextPeak = observedPeak.length ? Math.max(...observedPeak) : null;
  if (nextPeak != null && (peakMc == null || nextPeak >= peakMc * (1 + NEW_PEAK_PCT / 100))) {
    const rose = peakMc != null && nextPeak > peakMc;
    const pct = peakMc && rose ? ((nextPeak / peakMc) - 1) * 100 : null;
    peakMc = nextPeak;
    peakAt = obs.mcapUsd != null && Math.abs(obs.mcapUsd - nextPeak) / nextPeak < 0.01
      ? at
      : (obs.peakAt ? iso(obs.peakAt) : peakAt ?? at);
    if (rose) {
      milestones = push(milestones, {
        kind: "new_peak",
        at: peakAt,
        confidence: obs.confidence,
        mcapUsd: nextPeak,
        note: pct != null ? `Peak +${pct.toFixed(0)}%` : "New peak",
      });
    }
  } else if (nextPeak != null && peakMc != null && nextPeak > peakMc) {
    peakMc = nextPeak;
    if (obs.mcapUsd != null && Math.abs(obs.mcapUsd - nextPeak) / nextPeak < 0.01) peakAt = at;
  }

  const dd = drawdownPct(obs.mcapUsd, peakMc);
  const prevConf = cursor.lastConfidence;
  const confDrop = prevConf != null && obs.confidence != null ? prevConf - obs.confidence : null;
  const enteredDip = !cursor.inDip && (
    (confDrop != null && confDrop >= DIP_CONF_PTS) ||
    (dd != null && dd >= DIP_MCAP_PCT && (cursor.lastMcap == null || (obs.mcapUsd != null && obs.mcapUsd < cursor.lastMcap)))
  );
  if (enteredDip) {
    cursor = { ...cursor, inDip: true, dipFloorConf: obs.confidence, dipFloorMcap: obs.mcapUsd, dipDrawdownPct: dd };
    milestones = push(milestones, {
      kind: "dip",
      at,
      confidence: obs.confidence,
      mcapUsd: obs.mcapUsd,
      note: [
        confDrop != null && confDrop >= DIP_CONF_PTS ? `Conf −${confDrop.toFixed(0)}` : null,
        dd != null && dd >= DIP_MCAP_PCT ? `MC −${dd.toFixed(0)}% off peak` : null,
      ].filter(Boolean).join(" · ") || "Dip",
    });
  } else if (cursor.inDip) {
    const lowerConf = obs.confidence != null && cursor.dipFloorConf != null && obs.confidence < cursor.dipFloorConf;
    const lowerMc = obs.mcapUsd != null && (cursor.dipFloorMcap == null || obs.mcapUsd < cursor.dipFloorMcap);
    if (lowerConf || lowerMc) {
      cursor = {
        ...cursor,
        dipFloorConf: lowerConf ? obs.confidence : cursor.dipFloorConf,
        dipFloorMcap: lowerMc ? obs.mcapUsd : cursor.dipFloorMcap,
        dipDrawdownPct: dd ?? cursor.dipDrawdownPct,
      };
    }
  }

  const recentVolM5 = pushVol(base.recentVolM5 ?? [], obs.volM5);
  const below5k = isBelowDeadMc(obs.mcapUsd);
  const diedAt = lastDeadAt(milestones) ?? endedAt;
  const buyAt = obs.latestWalletBuyAt ?? null;
  const buyAfterDeath = Boolean(diedAt && buyAt && buyAt.getTime() > Date.parse(diedAt));
  const recoveredMc = obs.mcapUsd != null && Number.isFinite(obs.mcapUsd) && obs.mcapUsd >= DEAD_MC_USD;
  const waking = Boolean(diedAt && buyAfterDeath && recoveredMc);

  const climbed = cursor.inDip && cursor.dipFloorConf != null && obs.confidence != null && obs.confidence - cursor.dipFloorConf >= RECOVERY_CONF_PTS;
  const recrossed = cursor.inDip && obs.confidence != null && obs.confidence >= 80 && (cursor.dipFloorConf == null || cursor.dipFloorConf < 80);
  // MC-based dips need a real bounce off the floor (or reclaim near the peak), not just a confidence flicker at a lower MC.
  const mcBasedDip = cursor.dipDrawdownPct != null && cursor.dipDrawdownPct >= DIP_MCAP_PCT;
  const mcBounced = !mcBasedDip || (
    obs.mcapUsd != null && (
      (cursor.dipFloorMcap != null && obs.mcapUsd >= cursor.dipFloorMcap * 1.15) ||
      (peakMc != null && obs.mcapUsd >= peakMc * 0.85)
    )
  );
  if (waking || ((climbed || recrossed) && mcBounced)) {
    const survived = cursor.dipDrawdownPct;
    dipRecoveries += 1;
    waveCount = Math.max(waveCount, 1) + 1;
    if (survived != null) maxDrawdownSurvivedPct = Math.max(maxDrawdownSurvivedPct ?? 0, survived);
    milestones = push(milestones, {
      kind: "recovery",
      at,
      confidence: obs.confidence,
      mcapUsd: obs.mcapUsd,
      note: waking
        ? "Re-awakened: tracked wallet bought after MC below $5k"
        : survived != null ? `Recovered after −${survived.toFixed(0)}% drawdown` : "Confidence recovered",
    });
    cursor = { ...cursor, inDip: false, dipFloorConf: null, dipFloorMcap: null, dipDrawdownPct: null };
  }

  const volumeDead = dd != null && dd >= DEAD_DRAWDOWN_PCT && lowVolume(obs);
  const deadNow = (below5k || volumeDead) && !waking;
  if (deadNow && canAddDead(milestones)) {
    endedAt = endedAt ?? at;
    milestones = push(milestones, {
      kind: "dead",
      at,
      confidence: obs.confidence,
      mcapUsd: obs.mcapUsd,
      note: below5k ? "MC below $5k" : `>${DEAD_DRAWDOWN_PCT}% off peak with dead volume`,
    });
  }

  const start = obs.lockedAt ?? obs.firstSeenAt;
  const state: LifeState = {
    ...base,
    archetype,
    ageHours,
    lifecycleStage: "watching",
    waveCount,
    dipRecoveries,
    maxDrawdownSurvivedPct,
    peakMc,
    peakAt,
    timeToPeakMinutes: timeToPeakMinutes(start, peakAt),
    drawdownFromPeakPct: dd,
    endedAt,
    volWakeupX: wakeup,
    volWakeup: wakeup != null && wakeup >= WAKEUP_X,
    walletConviction: conviction,
    walletHold: hold,
    sniperBuySol: obs.sniperBuySol,
    flow,
    thesis: "",
    milestones,
    cursor: { ...cursor, lastConfidence: obs.confidence, lastMcap: obs.mcapUsd },
    recentVolM5,
  };
  state.lifecycleStage = decideStage(state, obs.lockedAt != null, obs.confidence, deadNow && state.endedAt != null && !(climbed || recrossed), waking);
  state.thesis = buildThesis(state);
  state.milestones = sortMilestones(state.milestones);
  return state;
}

export function applyHistory(obsList: LifeObs[], seed: LifeState | null = null): LifeState {
  return obsList.reduce<LifeState>((state, obs) => applyObservation(state, obs), seed ?? emptyLifeState());
}

export type LifePublic = {
  archetype: Archetype;
  ageHours: number | null;
  archetypeLabel: string;
  lifecycleStage: Stage;
  stageLabel: string;
  waveCount: number;
  dipRecoveries: number;
  maxDrawdownSurvivedPct: number | null;
  peakMc: number | null;
  peakAt: string | null;
  timeToPeakMinutes: number | null;
  drawdownFromPeakPct: number | null;
  endedAt: string | null;
  volWakeupX: number | null;
  volWakeup: boolean;
  walletConviction: WalletConviction;
  walletHold: WalletHold;
  sniperBuySol: number | null;
  convictionLabel: string;
  holdLabel: string;
  flow: FlowTag;
  flowLabel: string;
  thesis: string;
  cardThesis: string;
  milestones?: Milestone[];
};

export function toPublic(s: LifeState): LifePublic {
  return {
    archetype: s.archetype,
    ageHours: s.ageHours,
    archetypeLabel: archetypeLabel(s.archetype, s.ageHours),
    lifecycleStage: s.lifecycleStage,
    stageLabel: stageLabel(s.lifecycleStage, s.waveCount),
    waveCount: s.waveCount,
    dipRecoveries: s.dipRecoveries,
    maxDrawdownSurvivedPct: s.maxDrawdownSurvivedPct,
    peakMc: s.peakMc,
    peakAt: s.peakAt,
    timeToPeakMinutes: s.timeToPeakMinutes,
    drawdownFromPeakPct: s.drawdownFromPeakPct,
    endedAt: s.endedAt,
    volWakeupX: s.volWakeupX,
    volWakeup: s.volWakeup,
    walletConviction: s.walletConviction,
    walletHold: s.walletHold,
    sniperBuySol: s.sniperBuySol,
    convictionLabel: convictionLabel(s.walletConviction, s.sniperBuySol),
    holdLabel: holdLabel(s.walletHold),
    flow: s.flow,
    flowLabel: flowLabel(s.flow),
    thesis: buildThesis(s),
    cardThesis: cardThesis(s),
    milestones: s.milestones ? sortMilestones(s.milestones) : undefined,
  };
}

/** List payload: same fields, no milestone snapshots. */
export function toListPublic(s: LifeState): LifePublic {
  const pub = toPublic(s);
  delete pub.milestones;
  return pub;
}

export function stripMilestones(life: LifePublic): LifePublic {
  const { milestones: _drop, ...rest } = life;
  void _drop;
  return rest;
}
