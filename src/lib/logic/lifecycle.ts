/**
 * Age archetype, volume wake-up, wallet conviction, two-sided flow,
 * and compact lifecycle memory. Pure functions only — no DB, no RPC.
 */
import { holdUnconfirmedMcap, quoteConfirmedFlags, quoteNeedsConfirm } from "@/lib/logic/quote-tick";

export const FRESH_HOURS = 24;
export const YOUNG_DAYS = 30;
export const WAKEUP_X = 5;
export const NEW_PEAK_PCT = 15;
export const DIP_CONF_PTS = 8;
export const DIP_MCAP_PCT = 25;
export const RECOVERY_CONF_PTS = 6;
export const DEAD_DRAWDOWN_PCT = 75;
export const DEAD_MC_USD = 5_000;
/** Fresh tokens (<24h) move fast: a 20% fall off the running peak already counts as a price dip. */
export const DIP_MCAP_PCT_FRESH = 20;
/** Far enough off the peak that the run is over, whatever the volume says.
 *  For a locked token this only fires once market cap is also below the lock entry. */
export const DEAD_HARD_DRAWDOWN_PCT = 85;
/** Market-cap multiples of the lock entry that get their own milestone. */
export const GAIN_MULTIPLES = [2, 3, 5] as const;
/** After a 2x+ run, giving back this much off the peak is marked once per peak. */
export const GIVEBACK_PCT = 30;
/** A recovery needs the market cap to bounce this much off the dip floor (or come back within 15% of the peak). */
export const RECOVERY_BOUNCE_PCT = 50;
/** A token marked dead only counts as recovered once it is back within this much of its peak (or a tracked wallet re-wakes it). */
export const DEAD_RECLAIM_OFF_PEAK_PCT = 50;
/** Confidence-only dips closer together than this are one event. */
export const CONF_DIP_COOLDOWN_MIN = 30;
export const PROBE_SOL = 0.3;
export const CONVICTION_SOL = 2;

export type Archetype = "fresh" | "young" | "revival" | "unknown";
export type Stage = "watching" | "active" | "cooling" | "survived_dip" | "dead";
export type MilestoneKind =
  | "first_seen"
  | "conf80_lock"
  | "new_peak"
  | "gain_2x"
  | "gain_3x"
  | "gain_5x"
  | "dip"
  | "conf_dip"
  | "giveback"
  | "recovery"
  | "dead";
export type WalletConviction = "probe" | "normal" | "conviction" | "unknown";
export type WalletHold = "holding" | "sold" | "unknown";
export type FlowTag = "two_sided" | "one_sided" | "sell_pressure" | "unknown";

export type Milestone = {
  kind: MilestoneKind;
  at: string;
  confidence: number | null;
  mcapUsd: number | null;
  note: string | null;
  /** Market cap at the milestone vs the Conf80 lock entry, in %. Null before a lock or without an entry MC. */
  vsLockPct?: number | null;
  /** How far the market cap was below the running peak at the milestone, in % (0 = at the peak). */
  offPeakPct?: number | null;
  /** Public only: change from the milestone's market cap to the current market cap, in %. Never stored. */
  toNowPct?: number | null;
};

export type LifeCursor = {
  lastConfidence: number | null;
  lastMcap: number | null;
  inDip: boolean;
  dipFloorConf: number | null;
  dipFloorMcap: number | null;
  dipDrawdownPct: number | null;
  /** Highest market cap since the last recovery (or since tracking began). Price dips are measured off this. */
  swingHigh?: number | null;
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
  /** Frozen Conf80 lock entry market cap (null when not locked). */
  lockEntryMcap?: number | null;
  /** Latest observed market cap. */
  currentMcap?: number | null;
  /** Highest market cap seen at or after the lock (feeds the 2x/3x/5x milestones). */
  postLockPeakMc?: number | null;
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
  /** tokens.first_seen_mcap_usd, so the first_seen milestone carries a market cap. */
  firstSeenMcap?: number | null;
  /** conf80_locks.peak_mcap_usd / peak_at: the after-lock peak (live tick only, never during history replay). */
  lockPeakMcap?: number | null;
  lockPeakAt?: Date | null;
  /**
   * Set when a later reading repeats this market cap. An upward jump without it does not move
   * the peak, milestones, or swing high.
   */
  quoteConfirmed?: boolean;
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
    lockEntryMcap: null,
    currentMcap: null,
    postLockPeakMc: null,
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
  gain_2x: 3,
  gain_3x: 4,
  gain_5x: 5,
  conf_dip: 6,
  dip: 7,
  giveback: 8,
  recovery: 9,
  dead: 10,
};

function pctChange(now: number | null | undefined, then: number | null | undefined): number | null {
  if (now == null || then == null || !Number.isFinite(now) || !Number.isFinite(then) || !(then > 0) || now < 0) return null;
  return (now / then - 1) * 100;
}

function round1(n: number | null): number | null {
  return n == null ? null : Math.round(n * 10) / 10;
}

/** Fill toNowPct on each milestone from its own market cap to the current one. Read-time only. */
export function withMarketMoves(ms: Milestone[], currentMcap: number | null | undefined): Milestone[] {
  return ms.map((m) => ({ ...m, toNowPct: round1(pctChange(currentMcap, m.mcapUsd)) }));
}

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
  if (s.flow !== "unknown") parts.push(flowLabel(s.flow));
  if (s.lifecycleStage !== "watching") parts.push(stageLabel(s.lifecycleStage, s.waveCount));
  return parts.join(" · ");
}

function decideStage(s: Pick<LifeState, "endedAt" | "dipRecoveries" | "drawdownFromPeakPct" | "lifecycleStage" | "currentMcap" | "lockEntryMcap"> & { cursor?: Pick<LifeCursor, "inDip"> }, locked: boolean, conf: number | null, deadNow: boolean, waking = false): Stage {
  if (deadNow && !waking) return "dead";
  // A leftover endedAt must not keep a locked token dead while it is still at or above the lock entry (and not under $5k).
  const lockedAboveEntry = locked && !isBelowDeadMc(s.currentMcap) &&
    s.lockEntryMcap != null && s.lockEntryMcap > 0 &&
    s.currentMcap != null && Number.isFinite(s.currentMcap) && s.currentMcap >= s.lockEntryMcap;
  if (!waking && !lockedAboveEntry && s.endedAt && (s.drawdownFromPeakPct ?? 0) >= DEAD_DRAWDOWN_PCT - 5 && (conf == null || conf < 80)) return "dead";
  // An open price dip (market cap still below the dip threshold, no bounce yet) is cooling, whatever earlier waves survived.
  if (s.cursor?.inDip && (s.drawdownFromPeakPct ?? 0) >= DIP_MCAP_PCT_FRESH) return "cooling";
  if (s.dipRecoveries > 0 && (s.drawdownFromPeakPct == null || s.drawdownFromPeakPct < 50 || (conf != null && conf >= 80))) return "survived_dip";
  if ((s.drawdownFromPeakPct ?? 0) >= DIP_MCAP_PCT) return "cooling";
  if (locked || (conf != null && conf >= 80)) return "active";
  return "watching";
}

/**
 * The latest dead mark that still counts. For a locked token, a dead mark from before the lock (a tiny launch under $5k)
 * is history, not a verdict on the locked token, so it is ignored. `lockAtMs` is the lock time; null for unlocked tokens.
 */
export function lastDeadAt(ms: Milestone[], lockAtMs: number | null = null): string | null {
  const dead = sortMilestones(ms).filter((m) => m.kind === "dead" && (lockAtMs == null || Date.parse(m.at) + 1000 >= lockAtMs));
  return dead.length ? dead[dead.length - 1]!.at : null;
}

function recoveredAfterDead(ms: Milestone[], deadAt: string | null): boolean {
  if (!deadAt) return false;
  const t = Date.parse(deadAt);
  if (!Number.isFinite(t)) return false;
  return ms.some((m) => m.kind === "recovery" && Date.parse(m.at) > t);
}

function canAddDead(ms: Milestone[], lockAtMs: number | null = null): boolean {
  const at = lastDeadAt(ms, lockAtMs);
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

/** Peak-drawdown deaths (85% hard, or 75% with dead volume). Unlocked tokens are unchanged.
 *  Locked tokens with a known entry only die on those rules once market cap is also below the lock. */
export function peakDrawdownDeathApplies(locked: boolean, mcapUsd: number | null | undefined, lockEntryMcap: number | null | undefined): boolean {
  if (!locked || lockEntryMcap == null || !(lockEntryMcap > 0)) return true;
  return mcapUsd != null && Number.isFinite(mcapUsd) && mcapUsd < lockEntryMcap;
}

export function applyObservation(prev: LifeState | null, raw: LifeObs): LifeState {
  const basePeek = prev ?? emptyLifeState();
  const heldMcap = holdUnconfirmedMcap(basePeek.cursor.lastMcap, raw.mcapUsd, raw.quoteConfirmed === true);
  const obs: LifeObs = heldMcap === raw.mcapUsd ? raw : { ...raw, mcapUsd: heldMcap };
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

  const lockReached = Boolean(obs.lockedAt && obs.now.getTime() + 1000 >= obs.lockedAt.getTime());
  /** Locked tokens only: dead marks before the lock do not count, and none are made before it. */
  const lockAtMs = obs.lockedAt ? obs.lockedAt.getTime() : null;
  const deadAllowed = lockAtMs == null || lockReached;
  const entryMc = obs.lockEntryMcap != null && obs.lockEntryMcap > 0 ? obs.lockEntryMcap : null;
  /** Every milestone carries the market cap at the event, its move vs the lock entry, and how far it sat below the peak. */
  const mark = (row: Omit<Milestone, "vsLockPct" | "offPeakPct">, peakRef: number | null = peakMc): void => {
    const afterLock = lockReached && obs.lockedAt != null && Date.parse(row.at) + 1000 >= obs.lockedAt.getTime();
    milestones = push(milestones, {
      ...row,
      vsLockPct: afterLock ? round1(pctChange(row.mcapUsd, entryMc)) : null,
      offPeakPct: row.mcapUsd != null && peakRef != null && peakRef > 0 ? round1(Math.max(0, (1 - row.mcapUsd / Math.max(peakRef, row.mcapUsd)) * 100)) : null,
    });
  };

  if (obs.firstSeenAt && !milestones.some((m) => m.kind === "first_seen")) {
    mark({
      kind: "first_seen",
      at: iso(obs.firstSeenAt),
      confidence: null,
      mcapUsd: obs.firstSeenMcap != null && obs.firstSeenMcap > 0 ? obs.firstSeenMcap : null,
      note: "First seen by Keel",
    }, null);
  }
  if (obs.lockedAt && lockReached && !milestones.some((m) => m.kind === "conf80_lock")) {
    mark({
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
  // The lock's own after-entry peak is already printed (stamped by the live/gains step), so it can lift the peak on the live tick.
  let lockPeak = lockReached && obs.lockPeakMcap != null && obs.lockPeakMcap > 0 &&
    (obs.lockPeakAt == null || obs.lockPeakAt.getTime() <= now.getTime() + 1000) ? obs.lockPeakMcap : null;
  // A stored lock peak that is an absurd jump above every accepted reading is a bad print, not a high.
  const peakAnchor = [obs.mcapUsd, base.cursor.lastMcap, base.peakMc, base.postLockPeakMc, entryMc]
    .filter((n): n is number => n != null && n > 0)
    .reduce((hi, n) => Math.max(hi, n), 0);
  if (lockPeak != null && peakAnchor > 0 && quoteNeedsConfirm({ price: null, mcap: peakAnchor }, { price: null, mcap: lockPeak })) {
    lockPeak = null;
  }
  const lockPeakIso = lockPeak != null ? (obs.lockPeakAt ? iso(obs.lockPeakAt) : at) : null;
  const observedPeak = [peakMc, printedPeak, lockPeak, obs.mcapUsd].filter((n): n is number => n != null && n > 0);
  const nextPeak = observedPeak.length ? Math.max(...observedPeak) : null;
  const peakTime = (value: number): string => {
    if (obs.mcapUsd != null && Math.abs(obs.mcapUsd - value) / value < 0.01) return at;
    if (lockPeak != null && value === lockPeak && lockPeakIso) return lockPeakIso;
    return obs.peakAt ? iso(obs.peakAt) : peakAt ?? at;
  };
  if (nextPeak != null && (peakMc == null || nextPeak >= peakMc * (1 + NEW_PEAK_PCT / 100))) {
    const rose = peakMc != null && nextPeak > peakMc;
    const pct = peakMc && rose ? ((nextPeak / peakMc) - 1) * 100 : null;
    peakMc = nextPeak;
    peakAt = peakTime(nextPeak);
    if (rose) {
      mark({
        kind: "new_peak",
        at: peakAt,
        confidence: obs.confidence,
        mcapUsd: nextPeak,
        note: pct != null ? `Peak +${pct.toFixed(0)}%` : "New peak",
      });
    }
  } else if (nextPeak != null && peakMc != null && nextPeak > peakMc) {
    peakMc = nextPeak;
    peakAt = peakTime(nextPeak);
  }

  // Market-cap multiples of the lock entry (2x / 3x / 5x), each once. Only the after-lock high counts, never a pre-lock peak.
  let postLockPeakMc = base.postLockPeakMc ?? null;
  if (lockReached && entryMc != null) {
    const obsHigh = obs.mcapUsd != null && obs.mcapUsd > 0 ? obs.mcapUsd : null;
    const before = postLockPeakMc ?? entryMc;
    postLockPeakMc = Math.max(before, obsHigh ?? 0, lockPeak ?? 0);
    const crossAt = lockPeak != null && lockPeak >= (obsHigh ?? 0) && lockPeakIso ? lockPeakIso : at;
    for (const mult of GAIN_MULTIPLES) {
      const kind = `gain_${mult}x` as MilestoneKind;
      if (postLockPeakMc < entryMc * mult || milestones.some((m) => m.kind === kind)) continue;
      mark({ kind, at: crossAt, confidence: obs.confidence, mcapUsd: postLockPeakMc, note: `${mult}x from lock entry` });
    }
  }

  const dd = drawdownPct(obs.mcapUsd, peakMc);
  // Swing high: after a recovery the next dip is measured off the new local high, not the old all-time peak,
  // so a token already far below its peak does not log a "dip" on every small wiggle.
  // A higher all-time peak (including the lock's stored after-entry peak) always lifts the swing high.
  const swingBase = Math.max(cursor.swingHigh ?? 0, base.peakMc == null || (peakMc ?? 0) > base.peakMc ? peakMc ?? 0 : 0) || peakMc;
  const swingHigh = [swingBase, obs.mcapUsd].filter((v): v is number => v != null && v > 0).reduce((a, b) => Math.max(a, b), 0) || null;
  cursor = { ...cursor, swingHigh };
  const swingDd = drawdownPct(obs.mcapUsd, swingHigh);
  const prevConf = cursor.lastConfidence;
  const confDrop = prevConf != null && obs.confidence != null ? prevConf - obs.confidence : null;
  const dipPct = archetype === "fresh" ? DIP_MCAP_PCT_FRESH : DIP_MCAP_PCT;
  // A dip means the market cap actually fell: off the running peak by the threshold, and lower than the last reading.
  const priceDip = !cursor.inDip && swingDd != null && swingDd >= dipPct &&
    (cursor.lastMcap == null || (obs.mcapUsd != null && obs.mcapUsd < cursor.lastMcap));
  if (priceDip) {
    cursor = { ...cursor, inDip: true, dipFloorConf: obs.confidence, dipFloorMcap: obs.mcapUsd, dipDrawdownPct: dd };
    mark({
      kind: "dip",
      at,
      confidence: obs.confidence,
      mcapUsd: obs.mcapUsd,
      note: [
        swingHigh != null && peakMc != null && swingHigh < peakMc * 0.99
          ? `MC −${swingDd!.toFixed(0)}% off recent high (−${(dd ?? swingDd!).toFixed(0)}% off peak)`
          : `MC −${swingDd!.toFixed(0)}% off peak`,
        confDrop != null && confDrop >= DIP_CONF_PTS ? `conf −${confDrop.toFixed(0)}` : null]
        .filter(Boolean).join(" · "),
    });
  } else if (cursor.inDip) {
    const lowerConf = obs.confidence != null && cursor.dipFloorConf != null && obs.confidence < cursor.dipFloorConf;
    const lowerMc = obs.mcapUsd != null && (cursor.dipFloorMcap == null || obs.mcapUsd < cursor.dipFloorMcap);
    if (lowerConf || lowerMc) {
      cursor = {
        ...cursor,
        dipFloorConf: lowerConf ? obs.confidence : cursor.dipFloorConf,
        dipFloorMcap: lowerMc ? obs.mcapUsd : cursor.dipFloorMcap,
        dipDrawdownPct: lowerMc ? (dd ?? cursor.dipDrawdownPct) : cursor.dipDrawdownPct,
      };
    }
  }
  // Confidence fell but the market cap did not: recorded separately so it never reads as a price dip.
  const isDeadNow = lastDeadAt(milestones, lockAtMs) != null && !canAddDead(milestones, lockAtMs);
  if (!priceDip && !isDeadNow && confDrop != null && confDrop >= DIP_CONF_PTS) {
    const lastConfDip = [...milestones].reverse().find((m) => m.kind === "conf_dip");
    const coolOk = !lastConfDip || now.getTime() - Date.parse(lastConfDip.at) >= CONF_DIP_COOLDOWN_MIN * 60_000;
    if (coolOk) {
      mark({
        kind: "conf_dip",
        at,
        confidence: obs.confidence,
        mcapUsd: obs.mcapUsd,
        note: `Conf −${confDrop.toFixed(0)}, MC ${dd != null && dd >= 1 ? `−${dd.toFixed(0)}% off peak` : "holding"}`,
      });
    }
  }

  // Giveback: after a 2x+ run, the market cap falls GIVEBACK_PCT off the peak. Once per peak.
  const lastGain = [...milestones].reverse().find((m) => m.kind.startsWith("gain_"));
  if (lastGain && dd != null && dd >= GIVEBACK_PCT && obs.mcapUsd != null) {
    const since = Math.max(...milestones.filter((m) => m.kind === "new_peak" || m.kind.startsWith("gain_")).map((m) => Date.parse(m.at)));
    const already = milestones.some((m) => m.kind === "giveback" && Date.parse(m.at) >= since);
    if (!already) {
      const nowX = entryMc != null ? obs.mcapUsd / entryMc : null;
      mark({
        kind: "giveback",
        at,
        confidence: obs.confidence,
        mcapUsd: obs.mcapUsd,
        note: `Gave back ${dd.toFixed(0)}% off peak after ${lastGain.kind.slice(5)}${nowX != null ? ` · now ${nowX.toFixed(2)}x lock` : ""}`,
      });
    }
  }

  const recentVolM5 = pushVol(base.recentVolM5 ?? [], obs.volM5);
  const below5k = isBelowDeadMc(obs.mcapUsd);
  // A stored endedAt from before the lock (a pre-lock dead) is stale for a locked token.
  const endedAtLive = endedAt && lockAtMs != null && Date.parse(endedAt) + 1000 < lockAtMs ? null : endedAt;
  endedAt = endedAtLive;
  const diedAt = lastDeadAt(milestones, lockAtMs) ?? endedAtLive;
  const buyAt = obs.latestWalletBuyAt ?? null;
  const buyAfterDeath = Boolean(diedAt && buyAt && buyAt.getTime() > Date.parse(diedAt));
  const recoveredMc = obs.mcapUsd != null && Number.isFinite(obs.mcapUsd) && obs.mcapUsd >= DEAD_MC_USD;
  const waking = Boolean(diedAt && buyAfterDeath && recoveredMc);

  // Recovery is a market-cap bounce: well off the dip floor, or back near the peak. Confidence alone never counts.
  const deadNowMarked = Boolean(diedAt) && canAddDead(milestones, lockAtMs) === false;
  const bounced = cursor.inDip && obs.mcapUsd != null && (
    (cursor.dipFloorMcap != null && obs.mcapUsd >= cursor.dipFloorMcap * (1 + RECOVERY_BOUNCE_PCT / 100)) ||
    (peakMc != null && obs.mcapUsd >= peakMc * 0.85)
  ) && (
    // A dead token needs a real reclaim (back within half of its peak), not a bounce off the floor.
    !deadNowMarked || (peakMc != null && obs.mcapUsd >= peakMc * (1 - DEAD_RECLAIM_OFF_PEAK_PCT / 100))
  );
  const recovered = waking || bounced;
  if (recovered) {
    const survived = cursor.dipDrawdownPct;
    dipRecoveries += 1;
    waveCount = Math.max(waveCount, 1) + 1;
    if (survived != null) maxDrawdownSurvivedPct = Math.max(maxDrawdownSurvivedPct ?? 0, survived);
    const floorUp = cursor.dipFloorMcap != null && obs.mcapUsd != null ? pctChange(obs.mcapUsd, cursor.dipFloorMcap) : null;
    mark({
      kind: "recovery",
      at,
      confidence: obs.confidence,
      mcapUsd: obs.mcapUsd,
      note: waking
        ? "Re-awakened: tracked wallet bought after MC below $5k"
        : [survived != null ? `Recovered after −${survived.toFixed(0)}% drawdown` : "Recovered", floorUp != null ? `+${floorUp.toFixed(0)}% off the floor` : null]
          .filter(Boolean).join(" · "),
    });
    cursor = { ...cursor, inDip: false, dipFloorConf: null, dipFloorMcap: null, dipDrawdownPct: null, swingHigh: obs.mcapUsd };
  }

  const peakDeathOk = peakDrawdownDeathApplies(lockReached && obs.lockedAt != null, obs.mcapUsd, entryMc);
  const hardDead = dd != null && dd >= DEAD_HARD_DRAWDOWN_PCT && peakDeathOk;
  const volumeDead = dd != null && dd >= DEAD_DRAWDOWN_PCT && lowVolume(obs) && peakDeathOk;
  const deadNow = deadAllowed && (below5k || hardDead || volumeDead) && !waking && !recovered;
  if (deadNow && canAddDead(milestones, lockAtMs)) {
    endedAt = endedAt ?? at;
    mark({
      kind: "dead",
      at,
      confidence: obs.confidence,
      mcapUsd: obs.mcapUsd,
      note: below5k ? "MC below $5k" : hardDead ? `MC −${dd!.toFixed(0)}% off peak` : `>${DEAD_DRAWDOWN_PCT}% off peak with dead volume`,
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
    cursor: { ...cursor, lastConfidence: obs.confidence, lastMcap: obs.mcapUsd ?? cursor.lastMcap },
    recentVolM5,
    lockEntryMcap: entryMc ?? base.lockEntryMcap ?? null,
    postLockPeakMc,
    currentMcap: obs.mcapUsd ?? base.currentMcap ?? null,
  };
  state.lifecycleStage = decideStage(state, obs.lockedAt != null, obs.confidence, deadNow && state.endedAt != null, waking);
  state.thesis = buildThesis(state);
  state.milestones = sortMilestones(state.milestones);
  return state;
}


export function applyHistory(obsList: LifeObs[], seed: LifeState | null = null): LifeState {
  const flags = quoteConfirmedFlags(obsList.map((obs) => obs.mcapUsd));
  const marked = obsList.map((obs, index) => (flags[index] ? { ...obs, quoteConfirmed: true } : obs));
  return marked.reduce<LifeState>((state, obs) => applyObservation(state, obs), seed ?? emptyLifeState());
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
  /** Latest market cap the lifecycle saw. */
  currentMcap: number | null;
  /** Conf80 lock entry market cap (null when not locked). */
  lockEntryMcap: number | null;
  /** Current market cap vs the lock entry, in %. */
  nowVsLockPct: number | null;
  /** Current market cap below the peak, in % (same as drawdownFromPeakPct, kept explicit for the page). */
  nowOffPeakPct: number | null;
  /** Each milestone carries toNowPct: its market cap → current market cap. */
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
    currentMcap: s.currentMcap ?? s.cursor.lastMcap ?? null,
    lockEntryMcap: s.lockEntryMcap ?? null,
    nowVsLockPct: round1(pctChange(s.currentMcap ?? s.cursor.lastMcap, s.lockEntryMcap)),
    nowOffPeakPct: s.drawdownFromPeakPct != null ? round1(s.drawdownFromPeakPct) : null,
    milestones: s.milestones ? withMarketMoves(sortMilestones(s.milestones), s.currentMcap ?? s.cursor.lastMcap) : undefined,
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
