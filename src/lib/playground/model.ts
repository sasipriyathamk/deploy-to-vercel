/**
 * Lock playground labels. Display only: nothing here is read by scoring, locks, Intel, or crons.
 * Chasing / Holding up / Watching and the peak-time split are the review labels from the Dec 2026 lock study.
 */

export const CHASE_MOMENTUM = 89;
export const HOLD_MC_X = 0.9;
export const HOLD_LIQ_X = 0.8;
export const HOLD_HOLDERS_X = 0.95;
export const ACTIVITY_VOL_MC = 0.23;
export const ACTIVITY_SMART_UP = 4;
/** A single bad price tick (LEAN printed 1,918x) lives above this. */
export const SUSPECT_PEAK_X = 100;
/** Same grace as Fresh Tokens: a curve-pair timestamp inside two minutes is not a migration. */
export const MIG_AFTER_MS = 2 * 60_000;
/** Notes for the whole board, stored as a token note on this reserved id (not a mint). */
export const PLAYGROUND_BOARD = "KeepPgBoardNote111111111111";
export const WALLET_CAP = 24;

export type Outcome = "win" | "loss" | "open";
export type Verdict = "chasing" | "holding" | "watching";
export type PeakBucket = "lt1" | "h1_6" | "h6" | "no2x" | "unk";
export type McBand = "u20" | "20_50" | "50_100" | "100_250" | "250p" | "unknown";
export type ConfBand = "lt80" | "b80" | "b85" | "b90";
export type Mig = "pre" | "post";
export type MigSource = "pair" | "snapshot" | "unknown";

export const VERDICT_LABEL: Record<Verdict, string> = {
  chasing: "Chasing",
  holding: "Holding up",
  watching: "Watching",
};

export const PEAK_LABEL: Record<PeakBucket, string> = {
  lt1: "< 1h",
  h1_6: "1–6h",
  h6: "6h+",
  no2x: "No 2x",
  unk: "2x, time unknown",
};

export const BAND_LABEL: Record<McBand, string> = {
  u20: "< $20K",
  "20_50": "$20–50K",
  "50_100": "$50–100K",
  "100_250": "$100–250K",
  "250p": "$250K+",
  unknown: "MC unknown",
};

export const CONF_LABEL: Record<ConfBand, string> = {
  lt80: "< 80",
  b80: "80–84",
  b85: "85–89",
  b90: "90+",
};

export const OUTCOME_LABEL: Record<Outcome, string> = {
  win: "Hit 2x",
  open: "Open",
  loss: "Lost",
};

const BANDS: { id: McBand; min: number; max: number }[] = [
  { id: "u20", min: 0, max: 20_000 },
  { id: "20_50", min: 20_000, max: 50_000 },
  { id: "50_100", min: 50_000, max: 100_000 },
  { id: "100_250", min: 100_000, max: 250_000 },
  { id: "250p", min: 250_000, max: Number.POSITIVE_INFINITY },
];

export function mcBand(entry: number | null): McBand {
  if (entry == null || !(entry > 0)) return "unknown";
  for (const b of BANDS) {
    if (entry >= b.min && entry < b.max) return b.id;
  }
  return "250p";
}

export function confBand(conf: number): ConfBand {
  if (conf >= 90) return "b90";
  if (conf >= 85) return "b85";
  if (conf >= 80) return "b80";
  return "lt80";
}

export function hoursBetween(from: number | null, to: number | null): number | null {
  if (from == null || to == null) return null;
  const h = (to - from) / 3_600_000;
  return Number.isFinite(h) ? h : null;
}

/** Peak clock for a 2x lock. Negative or missing clocks stay "unknown" so a bad tick cannot land in a bucket. */
export function peakBucket(hit2x: boolean, hours: number | null): PeakBucket {
  if (!hit2x) return "no2x";
  if (hours == null || hours < 0) return "unk";
  if (hours < 1) return "lt1";
  if (hours < 6) return "h1_6";
  return "h6";
}

export function suspectPeak(peakX: number | null): boolean {
  return peakX != null && peakX > SUSPECT_PEAK_X;
}

export function holdingUp(
  lock: { mc: number | null; liq: number | null; holders: number | null },
  now: { mc: number | null; liq: number | null; holders: number | null },
): boolean {
  if (!(lock.mc != null && lock.mc > 0 && now.mc != null && now.mc >= lock.mc * HOLD_MC_X)) return false;
  if (!(lock.liq != null && lock.liq > 0 && now.liq != null && now.liq >= lock.liq * HOLD_LIQ_X)) return false;
  if (!(lock.holders != null && lock.holders > 0 && now.holders != null && now.holders >= lock.holders * HOLD_HOLDERS_X)) return false;
  return true;
}

/** Lock-level label. Momentum at lock wins, so a chase can still print Holding up later in the tree. */
export function tokenVerdict(momentum: number | null, held: boolean): Verdict {
  if (momentum != null && momentum >= CHASE_MOMENTUM) return "chasing";
  if (held) return "holding";
  return "watching";
}

export function stageVerdict(isLock: boolean, momentum: number | null, held: boolean): Verdict {
  if (!isLock && held) return "holding";
  if (momentum != null && momentum >= CHASE_MOMENTUM) return "chasing";
  return "watching";
}

export function activityFlag(volMc: number | null, smartDelta: number | null): boolean {
  return volMc != null && volMc >= ACTIVITY_VOL_MC && smartDelta != null && smartDelta >= ACTIVITY_SMART_UP;
}

export type MigClock = { migrated: boolean; at: number | null; source: MigSource | null };

/**
 * Pre-graduation lock that later left the curve.
 * Pair time is used when it is clearly after the lock. Otherwise the first snapshot that
 * says graduated. A graduated token with neither clock still counts as migrated.
 */
export function migrationClock(input: {
  pre: boolean;
  graduated: boolean;
  lockAt: number;
  pairAt: number | null;
  gradSnapAt: number | null;
}): MigClock {
  if (!input.pre || !input.graduated) return { migrated: false, at: null, source: null };
  if (input.pairAt != null && input.pairAt > input.lockAt + MIG_AFTER_MS) {
    return { migrated: true, at: input.pairAt, source: "pair" };
  }
  if (input.gradSnapAt != null && input.gradSnapAt > input.lockAt + MIG_AFTER_MS) {
    return { migrated: true, at: input.gradSnapAt, source: "snapshot" };
  }
  return { migrated: true, at: null, source: "unknown" };
}

export function istDay(t: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

export function hoursText(h: number | null): string {
  if (h == null || !Number.isFinite(h)) return "—";
  const abs = Math.abs(h);
  if (abs < 1 / 120) return "at lock";
  const m = Math.round(abs * 60);
  let body: string;
  if (m < 60) body = `${m}m`;
  else if (abs < 48) {
    const whole = Math.floor(abs);
    const min = Math.round((abs - whole) * 60);
    body = min && whole < 10 ? `${whole}h ${min}m` : `${abs < 10 ? abs.toFixed(1).replace(/\.0$/, "") : Math.round(abs)}h`;
  } else body = `${Math.round(abs / 24)}d`;
  return h < 0 ? `${body} before` : body;
}

export type PhaseSnap = {
  at: number | null;
  mcap: number | null;
  liq: number | null;
  holders: number | null;
  momentum: number | null;
  smart: number | null;
  kol: number | null;
};

export type PlayStage = {
  key: string;
  label: string;
  at: number | null;
  hours: number | null;
  mcap: number | null;
  liq: number | null;
  holders: number | null;
  momentum: number | null;
  smart: number | null;
  kol: number | null;
  volMc: number | null;
  verdict: Verdict;
  tone: "discover" | "lock" | "check" | "mig" | "dip" | "recover" | "win" | "peak" | "flag" | "now" | "dead";
  detail: string | null;
};

export type PlayWallet = {
  address: string;
  name: string | null;
  tags: string[];
  at: number | null;
  sol: number | null;
  usd: number | null;
  win30: number | null;
  pnl30: number | null;
  profit30: number | null;
  buys30: number | null;
  source: string;
};

export type PlayToken = {
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  lockAt: number;
  lockDay: string;
  conf: number;
  confBand: ConfBand;
  entry: number | null;
  mcBand: McBand;
  mig: Mig;
  migrated: boolean;
  migratedAt: number | null;
  migSource: MigSource | null;
  hoursToMig: number | null;
  peakX: number | null;
  peakAt: number | null;
  hoursToPeak: number | null;
  peakBucket: PeakBucket;
  nowX: number | null;
  nowMc: number | null;
  outcome: Outcome;
  logOnly: boolean;
  relock: boolean;
  suspect: boolean;
  verdict: Verdict;
  held: boolean;
  activity: boolean;
  dipRecover: boolean;
  intel: boolean;
  pro: { conf: number; at: number; entry: number | null } | null;
  phase: { lock: PhaseSnap; mig: PhaseSnap | null; peak: PhaseSnap | null };
  stages: PlayStage[];
  wallets: PlayWallet[];
  walletMore: number;
  walletNote: string;
  smartPath: { label: string; n: number | null }[];
};

export type RawSnap = {
  kind: string;
  at: number | null;
  mcap: number | null;
  liq: number | null;
  holders: number | null;
  momentum: number | null;
  smart: number | null;
  kol: number | null;
  volH1: number | null;
  /** Stored vol/mcap ratio when the row does not carry hourly volume. */
  volMc: number | null;
  graduated: boolean | null;
};

export type RawMile = { kind: string; at: number; mcap: number | null; off: number | null; note: string | null };

export type WalletIn = {
  address: string;
  name: string | null;
  tag: "tracked" | "follow" | "smart" | "kol";
  at: number | null;
  sol: number | null;
  usd: number | null;
  win30: number | null;
  pnl30: number | null;
  profit30: number | null;
  buys30: number | null;
  via: "buy" | "follow" | "cache" | "book";
};

const MILE_LABEL: Record<string, { label: string; tone: PlayStage["tone"] }> = {
  dip: { label: "Dip", tone: "dip" },
  giveback: { label: "Giveback", tone: "dip" },
  recovery: { label: "Recovery", tone: "recover" },
  gain_2x: { label: "Hit 2x", tone: "win" },
  gain_3x: { label: "Hit 3x", tone: "win" },
  gain_5x: { label: "Hit 5x", tone: "win" },
  dead: { label: "Dead", tone: "dead" },
};

const SNAP_LABEL: Record<string, string> = {
  discovery: "Discovery",
  lock: "Lock",
  f15: "+15m",
  f60: "+1h",
  f360: "+6h",
  trigger: "Trigger",
};

function volMcOf(snap: { mcap: number | null; volH1: number | null; volMc: number | null } | null): number | null {
  if (!snap) return null;
  if (snap.volMc != null && Number.isFinite(snap.volMc)) return snap.volMc;
  if (snap.mcap == null || !(snap.mcap > 0) || snap.volH1 == null) return null;
  return snap.volH1 / snap.mcap;
}

function richer<T>(a: T | null, b: T | null): T | null {
  return a != null ? a : b;
}

export function dippedThenRecovered(miles: RawMile[], hit2xAt: number | null, peakX: number | null): boolean {
  const dips = miles.filter((m) => (m.kind === "dip" || m.kind === "giveback") && (m.off ?? 0) >= 50 && m.at > 0);
  if (!dips.length) return false;
  const first = Math.min(...dips.map((d) => d.at));
  if (hit2xAt != null && hit2xAt > first && (peakX ?? 0) >= 2) return true;
  return miles.some((m) => (m.kind === "gain_2x" || m.kind === "gain_3x" || m.kind === "gain_5x") && m.at > first);
}

function near(a: number | null, b: number | null, ms: number): boolean {
  return a != null && b != null && Math.abs(a - b) <= ms;
}

export function mergeWallets(rows: WalletIn[]): { wallets: PlayWallet[]; more: number } {
  type Acc = PlayWallet & { vias: string[] };
  const map = new Map<string, Acc>();
  const rank = (t: string) => (t === "tracked" ? 0 : t === "follow" ? 1 : t === "smart" ? 2 : 3);
  for (const row of rows) {
    const address = row.address.trim();
    if (!address) continue;
    const cur = map.get(address) ?? {
      address,
      name: null,
      tags: [],
      at: null,
      sol: null,
      usd: null,
      win30: null,
      pnl30: null,
      profit30: null,
      buys30: null,
      source: "",
      vias: [] as string[],
    };
    if (row.name && !cur.name) cur.name = row.name;
    if (!cur.vias.includes(row.via)) cur.vias.push(row.via);
    if (!cur.tags.includes(row.tag)) cur.tags.push(row.tag);
    if (cur.at == null || (row.at != null && row.at < cur.at)) cur.at = row.at;
    cur.sol = richer(cur.sol, row.sol);
    cur.usd = richer(cur.usd, row.usd);
    cur.win30 = richer(cur.win30, row.win30);
    cur.pnl30 = richer(cur.pnl30, row.pnl30);
    cur.profit30 = richer(cur.profit30, row.profit30);
    cur.buys30 = richer(cur.buys30, row.buys30);
    map.set(address, cur);
  }
  const all = [...map.values()].sort((a, b) => {
    const ta = Math.min(...a.tags.map(rank));
    const tb = Math.min(...b.tags.map(rank));
    if (ta !== tb) return ta - tb;
    return (b.win30 ?? -1) - (a.win30 ?? -1);
  });
  for (const w of all) {
    const bits: string[] = [];
    if (w.vias.includes("buy")) bits.push("tracked wallet buy");
    if (w.vias.includes("follow")) bits.push("wallet-follow book");
    if (w.vias.includes("cache")) bits.push("cached GMGN holder list");
    if (w.vias.includes("book")) bits.push("smart-wallet book");
    w.source = bits.join(" · ") || "stored";
    w.tags.sort((a, b) => rank(a) - rank(b));
  }
  const shown = all.slice(0, WALLET_CAP).map(({ vias: _vias, ...w }) => w);
  return { wallets: shown, more: Math.max(0, all.length - WALLET_CAP) };
}

export function walletNote(token: { smartPath: { label: string; n: number | null }[] }, wallets: PlayWallet[], more: number): string {
  const tracked = wallets.filter((w) => w.tags.includes("tracked")).length;
  const follow = wallets.filter((w) => w.tags.includes("follow") && !w.tags.includes("tracked")).length;
  const named = wallets.filter((w) => w.tags.includes("smart") || w.tags.includes("kol")).length;
  const shown = tracked + follow + named;
  const counts = token.smartPath.map((p) => p.n).filter((n): n is number => n != null);
  const countBit = counts.length ? `Smart-wallet count along the path: ${token.smartPath.filter((p) => p.n != null).map((p) => `${p.label} ${p.n}`).join(" → ")}.` : "No smart-wallet count is stored.";
  if (!shown && more === 0) {
    return `${countBit} Wallet addresses are not stored for this token. Keel keeps a name only when a tracked wallet bought it, the smart-wallet book has seen this mint, or a GMGN holder list was already cached. This page does not call GMGN.`;
  }
  const parts = [
    tracked ? `${tracked} tracked buy${tracked === 1 ? "" : "s"}` : "",
    follow ? `${follow} wallet-follow` : "",
    named ? `${named} named smart/KOL` : "",
    more ? `${more} more not listed` : "",
  ].filter(Boolean);
  return `${countBit} Names on file: ${parts.join(", ")}.`;
}

type Draft = Omit<PlayStage, "hours" | "verdict"> & { isLock?: boolean };

const holdOf = (s: { mcap: number | null; liq: number | null; holders: number | null }) => ({ mc: s.mcap, liq: s.liq, holders: s.holders });

function stageFrom(lockAt: number, base: PhaseSnap, d: Draft): PlayStage {
  const held = d.isLock ? false : holdingUp(holdOf(base), holdOf(d));
  return {
    key: d.key,
    label: d.label,
    at: d.at,
    hours: hoursBetween(lockAt, d.at),
    mcap: d.mcap,
    liq: d.liq,
    holders: d.holders,
    momentum: d.momentum,
    smart: d.smart,
    kol: d.kol,
    volMc: d.volMc,
    verdict: stageVerdict(Boolean(d.isLock), d.momentum, held),
    tone: d.tone,
    detail: d.detail,
  };
}

export function buildStages(input: {
  lockAt: number;
  seenAt: number | null;
  seenMc: number | null;
  entry: number | null;
  lockLiq: number | null;
  lockMom: number | null;
  peakX: number | null;
  peakAt: number | null;
  peakMc: number | null;
  hit2xAt: number | null;
  nowMc: number | null;
  nowAt: number | null;
  nowLiq: number | null;
  nowHolders: number | null;
  nowMom: number | null;
  suspect: boolean;
  migratedAt: number | null;
  migSource: MigSource | null;
  snaps: RawSnap[];
  probes: { m30: RawSnap | null; h3: RawSnap | null };
  miles: RawMile[];
  relock: boolean;
  firstLockAt: number | null;
}): { stages: PlayStage[]; base: PhaseSnap; held: boolean; activity: boolean; phase: PlayToken["phase"] } {
  const snaps = [...input.snaps].filter((s) => s.at != null).sort((a, b) => a.at! - b.at!);
  const lockSnap = snaps.find((s) => s.kind === "lock") ?? null;
  const base: PhaseSnap = {
    at: input.lockAt,
    mcap: input.entry ?? lockSnap?.mcap ?? null,
    liq: input.lockLiq ?? lockSnap?.liq ?? null,
    holders: lockSnap?.holders ?? null,
    momentum: input.lockMom ?? lockSnap?.momentum ?? null,
    smart: lockSnap?.smart ?? null,
    kol: lockSnap?.kol ?? null,
  };
  const drafts: Draft[] = [];
  const disc = snaps.find((s) => s.kind === "discovery");
  if (disc || input.seenAt) {
    drafts.push({
      key: "discovery",
      label: "Discovery",
      at: disc?.at ?? input.seenAt,
      mcap: disc?.mcap ?? input.seenMc,
      liq: disc?.liq ?? null,
      holders: disc?.holders ?? null,
      momentum: disc?.momentum ?? null,
      smart: disc?.smart ?? null,
      kol: disc?.kol ?? null,
      volMc: disc ? volMcOf(disc) : null,
      tone: "discover",
      detail: disc ? null : "First time Keel saw the token. No discovery snapshot.",
    });
  }
  drafts.push({
    key: "lock",
    label: "Lock",
    at: input.lockAt,
    isLock: true,
    mcap: base.mcap,
    liq: base.liq,
    holders: base.holders,
    momentum: base.momentum,
    smart: base.smart,
    kol: base.kol,
    volMc: lockSnap ? volMcOf(lockSnap) : null,
    tone: "lock",
    detail: input.relock && input.firstLockAt && input.firstLockAt < input.lockAt
      ? `Re-lock. First lock was ${hoursText(hoursBetween(input.firstLockAt, input.lockAt))} earlier.`
      : base.momentum == null ? "Momentum at lock was not stored." : null,
  });
  for (const s of snaps) {
    if (s.kind === "discovery" || s.kind === "lock") continue;
    if (s.at == null || s.at < input.lockAt - 60_000) continue;
    drafts.push({
      key: `snap-${s.kind}-${s.at}`,
      label: SNAP_LABEL[s.kind] ?? s.kind,
      at: s.at,
      mcap: s.mcap,
      liq: s.liq,
      holders: s.holders,
      momentum: s.momentum,
      smart: s.smart,
      kol: s.kol,
      volMc: volMcOf(s),
      tone: "check",
      detail: null,
    });
  }
  const addProbe = (key: string, label: string, p: RawSnap | null, tone: Draft["tone"], detail: string | null) => {
    if (!p?.at) return;
    if (drafts.some((d) => near(d.at, p.at, 8 * 60_000) && d.label === label)) return;
    drafts.push({
      key, label, at: p.at, mcap: p.mcap, liq: p.liq, holders: p.holders, momentum: p.momentum,
      smart: p.smart, kol: p.kol, volMc: volMcOf(p), tone, detail,
    });
  };
  const inHoldWindow = snaps.find((s) => s.at != null && s.at >= input.lockAt + 20 * 60_000 && s.at < input.lockAt + 50 * 60_000) ?? null;
  addProbe("m30", "+30m", input.probes.m30, "check", null);
  if (!input.probes.m30?.at && inHoldWindow) {
    const existing = drafts.find((d) => d.at === inHoldWindow.at);
    if (existing) existing.key = "m30";
  }
  const h3 = input.probes.h3;
  const h3Vol = volMcOf(h3);
  const smartDelta = h3?.smart != null && base.smart != null ? h3.smart - base.smart : null;
  const awake = activityFlag(h3Vol, smartDelta);
  addProbe(
    "h3",
    "+3–4h",
    h3,
    awake ? "flag" : "check",
    h3
      ? `Volume/mcap ${h3Vol == null ? "—" : h3Vol.toFixed(2)}, smart ${smartDelta == null ? "—" : `${smartDelta >= 0 ? "+" : ""}${smartDelta}`} since lock.${awake ? " Awake flag: a watch, not a buy." : ""}`
      : null,
  );
  if (input.migratedAt) {
    const migSnap = snaps
      .filter((s) => s.at != null && Math.abs(s.at - input.migratedAt!) <= 45 * 60_000)
      .sort((a, b) => Math.abs(a.at! - input.migratedAt!) - Math.abs(b.at! - input.migratedAt!))[0] ?? null;
    drafts.push({
      key: "migration",
      label: "Migrated",
      at: input.migratedAt,
      mcap: migSnap?.mcap ?? null,
      liq: migSnap?.liq ?? null,
      holders: migSnap?.holders ?? null,
      momentum: migSnap?.momentum ?? null,
      smart: migSnap?.smart ?? null,
      kol: migSnap?.kol ?? null,
      volMc: volMcOf(migSnap),
      tone: "mig",
      detail: input.migSource === "pair"
        ? "Migration clock is the new pair time."
        : "Migration clock is the first snapshot that says graduated. Pair time was not after the lock.",
    });
  }
  const miles = input.miles.filter((m) => m.at > 0).sort((a, b) => a.at - b.at);
  for (const m of miles) {
    const meta = MILE_LABEL[m.kind];
    if (!meta) continue;
    if (m.kind === "dip" || m.kind === "giveback") {
      if ((m.off ?? 0) < 25 && m.kind === "dip") continue;
    }
    drafts.push({
      key: `mile-${m.kind}-${m.at}`,
      label: meta.label,
      at: m.at,
      mcap: m.mcap,
      liq: null,
      holders: null,
      momentum: null,
      smart: null,
      kol: null,
      volMc: null,
      tone: meta.tone,
      detail: m.off != null ? `${Math.round(m.off)}% off the running peak.${m.note ? ` ${m.note}` : ""}` : m.note,
    });
  }
  if (input.peakAt && input.peakMc != null) {
    const dup = drafts.some((d) => d.tone === "peak" || (d.tone === "win" && near(d.at, input.peakAt, 10 * 60_000) && d.label === "Hit 2x" && input.peakX != null && input.peakX < 3));
    if (!dup) {
      drafts.push({
        key: "peak",
        label: "Peak",
        at: input.peakAt,
        mcap: input.peakMc,
        liq: null,
        holders: null,
        momentum: null,
        smart: null,
        kol: null,
        volMc: null,
        tone: "peak",
        detail: input.suspect ? "Suspect tick. Multiple is above 100x, so it is left out of medians." : `Peak ${hoursText(hoursBetween(input.lockAt, input.peakAt))} after lock.`,
      });
    } else if (input.suspect) {
      const hit = drafts.find((d) => near(d.at, input.peakAt, 10 * 60_000));
      if (hit) hit.detail = "Suspect tick. Multiple is above 100x, so it is left out of medians.";
    }
  }
  drafts.push({
    key: "now",
    label: "Now",
    at: input.nowAt,
    mcap: input.nowMc,
    liq: input.nowLiq,
    holders: input.nowHolders,
    momentum: input.nowMom,
    smart: null,
    kol: null,
    volMc: null,
    tone: "now",
    detail: input.nowMom != null ? "Momentum here is the latest stored GMGN reading, not a historical snapshot." : null,
  });
  drafts.sort((a, b) => (a.at ?? Number.MAX_SAFE_INTEGER) - (b.at ?? Number.MAX_SAFE_INTEGER));
  const stages = drafts.map((d) => stageFrom(input.lockAt, base, d));
  const m30 = stages.find((s) => s.key === "m30") ?? stages.find((s) => s.label === "+30m");
  const held = m30 ? holdingUp(holdOf(base), holdOf(m30)) : false;
  if (m30 && !held) {
    const missing = [
      !(base.mcap != null && base.mcap > 0 && m30.mcap != null) ? "MC" : "",
      !(base.liq != null && base.liq > 0 && m30.liq != null) ? "liquidity" : "",
      !(base.holders != null && base.holders > 0 && m30.holders != null) ? "holders" : "",
    ].filter(Boolean);
    m30.detail = missing.length
      ? `Holding up needs MC, liquidity and holders versus the lock. Missing ${missing.join(", ")}.`
      : "Below the holding line (MC 0.9x, liquidity 0.8x, holders 0.95x).";
  }
  const migStage = stages.find((s) => s.key === "migration") ?? null;
  const peakStage = stages.find((s) => s.tone === "peak") ?? stages.find((s) => s.label === "Hit 2x") ?? null;
  return {
    stages,
    base,
    held,
    activity: awake,
    phase: {
      lock: base,
      mig: migStage
        ? { at: migStage.at, mcap: migStage.mcap, liq: migStage.liq, holders: migStage.holders, momentum: migStage.momentum, smart: migStage.smart, kol: migStage.kol }
        : input.migratedAt
          ? { at: input.migratedAt, mcap: null, liq: null, holders: null, momentum: null, smart: null, kol: null }
          : null,
      peak: peakStage
        ? { at: peakStage.at, mcap: peakStage.mcap ?? input.peakMc, liq: peakStage.liq, holders: peakStage.holders, momentum: peakStage.momentum, smart: peakStage.smart, kol: peakStage.kol }
        : input.peakMc != null
          ? { at: input.peakAt, mcap: input.peakMc, liq: null, holders: null, momentum: null, smart: null, kol: null }
          : null,
    },
  };
}

export type PlayFilters = {
  outcomes: Outcome[];
  confs: ConfBand[];
  bands: McBand[];
  migs: Mig[];
  verdicts: Verdict[];
  peaks: PeakBucket[];
  from: string;
  to: string;
  q: string;
  hideLog: boolean;
  hideRelock: boolean;
  hideSuspect: boolean;
};

export const OPEN_FILTERS: PlayFilters = {
  outcomes: [], confs: [], bands: [], migs: [], verdicts: [], peaks: [],
  from: "", to: "", q: "", hideLog: false, hideRelock: false, hideSuspect: false,
};

export function applyFilters(rows: PlayToken[], f: PlayFilters): PlayToken[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.hideLog && r.logOnly) return false;
    if (f.hideRelock && r.relock) return false;
    if (f.hideSuspect && r.suspect) return false;
    if (f.outcomes.length && !f.outcomes.includes(r.outcome)) return false;
    if (f.confs.length && !f.confs.includes(r.confBand)) return false;
    if (f.bands.length && !f.bands.includes(r.mcBand)) return false;
    if (f.migs.length && !f.migs.includes(r.mig)) return false;
    if (f.verdicts.length && !f.verdicts.includes(r.verdict)) return false;
    if (f.peaks.length && !f.peaks.includes(r.peakBucket)) return false;
    if (f.from && r.lockDay < f.from) return false;
    if (f.to && r.lockDay > f.to) return false;
    if (q && !`${r.symbol} ${r.name ?? ""} ${r.mint}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function median(values: number[]): number | null {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

export type BoardStats = {
  n: number;
  win: number;
  loss: number;
  open: number;
  winRate: number | null;
  medPeak: number | null;
  medHours: number | null;
  chasing: number;
  chasingDead: number | null;
  holding: number;
  late: number;
  fast: number;
  suspect: number;
};

/** Medians ignore suspect peaks, log-only entries and re-locks, matching the review board's stat rules. */
export function boardStats(rows: PlayToken[]): BoardStats {
  const clean = rows.filter((r) => !r.logOnly && !r.relock);
  const usable = clean.filter((r) => !r.suspect);
  const win = usable.filter((r) => r.outcome === "win");
  const loss = usable.filter((r) => r.outcome === "loss");
  const chasing = usable.filter((r) => r.verdict === "chasing");
  const chasingResolved = chasing.filter((r) => r.outcome === "win" || r.outcome === "loss");
  const chasingLoss = chasingResolved.filter((r) => r.outcome === "loss").length;
  const hours = win.map((r) => r.hoursToPeak).filter((h): h is number => h != null && h >= 0);
  return {
    n: rows.length,
    win: win.length,
    loss: loss.length,
    open: usable.filter((r) => r.outcome === "open").length,
    winRate: win.length + loss.length ? win.length / (win.length + loss.length) : null,
    medPeak: median(usable.map((r) => r.peakX).filter((n): n is number => n != null)),
    medHours: median(hours),
    chasing: chasing.length,
    chasingDead: chasingResolved.length ? chasingLoss / chasingResolved.length : null,
    holding: usable.filter((r) => r.verdict === "holding").length,
    late: win.filter((r) => r.peakBucket === "h6").length,
    fast: win.filter((r) => r.peakBucket === "lt1").length,
    suspect: rows.filter((r) => r.suspect).length,
  };
}

export type PeakBin = { id: string; label: string; n: number; suspect: boolean };

const PEAK_BINS: { id: string; label: string; min: number; max: number; suspect?: boolean }[] = [
  { id: "lt1", label: "<1x", min: 0, max: 1 },
  { id: "1_2", label: "1–2x", min: 1, max: 2 },
  { id: "2_3", label: "2–3x", min: 2, max: 3 },
  { id: "3_5", label: "3–5x", min: 3, max: 5 },
  { id: "5_10", label: "5–10x", min: 5, max: 10 },
  { id: "10_20", label: "10–20x", min: 10, max: 20 },
  { id: "20_100", label: "20–100x", min: 20, max: 100.0000001 },
  { id: "bad", label: ">100x", min: 100.0000001, max: Number.POSITIVE_INFINITY, suspect: true },
];

export function peakBins(rows: PlayToken[]): PeakBin[] {
  const counts = new Map(PEAK_BINS.map((b) => [b.id, 0]));
  for (const r of rows) {
    if (r.peakX == null) continue;
    const bin = PEAK_BINS.find((b) => r.peakX! >= b.min && r.peakX! < b.max);
    if (bin) counts.set(bin.id, (counts.get(bin.id) ?? 0) + 1);
  }
  return PEAK_BINS.map((b) => ({ id: b.id, label: b.label, n: counts.get(b.id) ?? 0, suspect: Boolean(b.suspect) }));
}

export type TimeSplit = {
  id: "lt1" | "h1_6" | "h6";
  label: string;
  chasing: number;
  other: number;
};

export function timeToPeak(rows: PlayToken[], now: number): {
  bars: TimeSplit[];
  medianAll: number | null;
  medianChase: number | null;
  medianCalm: number | null;
  aged: number;
} {
  const agedCut = now - 12 * 3_600_000;
  const sample = rows.filter((r) => r.outcome === "win" && !r.suspect && r.hoursToPeak != null && r.hoursToPeak >= 0 && r.lockAt <= agedCut);
  const bars: TimeSplit[] = [
    { id: "lt1", label: "< 1h", chasing: 0, other: 0 },
    { id: "h1_6", label: "1–6h", chasing: 0, other: 0 },
    { id: "h6", label: "6h+", chasing: 0, other: 0 },
  ];
  for (const r of sample) {
    const bar = bars.find((b) => b.id === r.peakBucket);
    if (!bar) continue;
    if (r.verdict === "chasing") bar.chasing += 1;
    else bar.other += 1;
  }
  const hours = (list: PlayToken[]) => list.map((r) => r.hoursToPeak).filter((h): h is number => h != null);
  return {
    bars,
    medianAll: median(hours(sample)),
    medianChase: median(hours(sample.filter((r) => r.verdict === "chasing"))),
    medianCalm: median(hours(sample.filter((r) => r.verdict !== "chasing"))),
    aged: sample.length,
  };
}

export type OutcomeBar = { id: string; label: string; win: number; open: number; loss: number };

export function outcomeBars(rows: PlayToken[], key: "mcBand" | "verdict"): OutcomeBar[] {
  const order = key === "mcBand"
    ? (["u20", "20_50", "50_100", "100_250", "250p"] as McBand[])
    : (["chasing", "holding", "watching"] as Verdict[]);
  const labels = key === "mcBand" ? BAND_LABEL : VERDICT_LABEL;
  return order.map((id) => {
    const list = rows.filter((r) => !r.suspect && (key === "mcBand" ? r.mcBand === id : r.verdict === id));
    return {
      id,
      label: labels[id as keyof typeof labels],
      win: list.filter((r) => r.outcome === "win").length,
      open: list.filter((r) => r.outcome === "open").length,
      loss: list.filter((r) => r.outcome === "loss").length,
    };
  });
}

export type ScatterPoint = { mint: string; symbol: string; mc: number; peak: number; outcome: Outcome; suspect: boolean };

export function scatterPoints(rows: PlayToken[]): ScatterPoint[] {
  return rows.flatMap((r) => {
    if (r.entry == null || !(r.entry > 0) || r.peakX == null) return [];
    return [{ mint: r.mint, symbol: r.symbol, mc: r.entry, peak: r.peakX, outcome: r.outcome, suspect: r.suspect }];
  });
}

export type Cohort = {
  n: number;
  medHoursMig: number | null;
  medHoursPeak: number | null;
  medMom: number | null;
  medSmartLock: number | null;
  medSmartMig: number | null;
  medSmartPeak: number | null;
  medLiqX: number | null;
  medHoldersX: number | null;
  medMcX: number | null;
  named: number;
};

function ratio(a: number | null, b: number | null): number | null {
  if (a == null || b == null || !(b > 0) || !(a > 0)) return null;
  return a / b;
}

export function cohortOf(rows: PlayToken[]): Cohort {
  return {
    n: rows.length,
    medHoursMig: median(rows.map((r) => r.hoursToMig).filter((n): n is number => n != null && n >= 0)),
    medHoursPeak: median(rows.filter((r) => !r.suspect).map((r) => r.hoursToPeak).filter((n): n is number => n != null && n >= 0)),
    medMom: median(rows.map((r) => r.phase.lock.momentum).filter((n): n is number => n != null)),
    medSmartLock: median(rows.map((r) => r.phase.lock.smart).filter((n): n is number => n != null)),
    medSmartMig: median(rows.map((r) => r.phase.mig?.smart).filter((n): n is number => n != null)),
    medSmartPeak: median(rows.map((r) => r.phase.peak?.smart).filter((n): n is number => n != null)),
    medLiqX: median(rows.map((r) => ratio(r.phase.mig?.liq ?? null, r.phase.lock.liq)).filter((n): n is number => n != null)),
    medHoldersX: median(rows.map((r) => ratio(r.phase.mig?.holders ?? null, r.phase.lock.holders)).filter((n): n is number => n != null)),
    medMcX: median(rows.map((r) => ratio(r.phase.mig?.mcap ?? null, r.phase.lock.mcap)).filter((n): n is number => n != null)),
    named: rows.filter((r) => r.wallets.length > 0).length,
  };
}

function numText(v: number | null, digits = 1): string {
  if (v == null) return "n/a";
  const abs = Math.abs(v);
  const s = abs >= 100 ? v.toFixed(0) : abs >= 10 ? v.toFixed(Math.min(1, digits)) : v.toFixed(digits);
  return s.replace(/\.0$/, "");
}

export type MigrationStory = {
  pre: number;
  moved: number;
  still: number;
  clock: number;
  x15: number;
  x2: number;
  x3: number;
  x5: number;
  ran: Cohort;
  missed: Cohort;
  text: string;
};

export function migrationStory(rows: PlayToken[]): MigrationStory {
  const pre = rows.filter((r) => r.mig === "pre");
  const moved = pre.filter((r) => r.migrated);
  const still = pre.filter((r) => !r.migrated);
  const ranRows = moved.filter((r) => (r.peakX ?? 0) >= 2 && !r.suspect);
  const missedRows = moved.filter((r) => !((r.peakX ?? 0) >= 2) || r.suspect);
  const ran = cohortOf(ranRows);
  const missed = cohortOf(missedRows.filter((r) => !r.suspect));
  const hit = (x: number) => moved.filter((r) => (r.peakX ?? 0) >= x && !r.suspect).length;
  const x15 = hit(1.5);
  const x2 = hit(2);
  const x3 = hit(3);
  const x5 = hit(5);
  const clock = moved.filter((r) => r.migratedAt != null).length;
  const bits = [
    `${pre.length} lock${pre.length === 1 ? "" : "s"} were taken on the bonding curve.`,
    `${moved.length} later migrated${still.length ? ` and ${still.length} ${still.length === 1 ? "is" : "are"} still on the curve` : ""}.`,
    moved.length
      ? `Of the migrated locks, ${x15} reached 1.5x, ${x2} reached 2x, ${x3} reached 3x and ${x5} reached 5x${moved.some((r) => r.suspect) ? " (suspect peaks above 100x are left out)" : ""}.`
      : "",
    clock < moved.length ? `${moved.length - clock} migrated without a stored clock, so lock-to-migration time is only counted where the pair time or a snapshot says when.` : "",
  ];
  if (ran.n && ran.medHoursMig != null) bits.push(`The 2x group migrated a median ${hoursText(ran.medHoursMig)} after lock.`);
  if (ran.medSmartLock != null || ran.medSmartMig != null) {
    bits.push(`Smart wallets on those runners: median ${numText(ran.medSmartLock, 0)} at lock, ${numText(ran.medSmartMig, 0)} at migration, ${numText(ran.medSmartPeak, 0)} at the peak.`);
  }
  if (missed.n && (missed.medHoursMig != null || missed.medSmartLock != null)) {
    bits.push(`The migrated locks that never reached 2x: median ${hoursText(missed.medHoursMig)} to migration, smart ${numText(missed.medSmartLock, 0)} at lock and ${numText(missed.medSmartMig, 0)} at migration.`);
  }
  if (ran.medMom != null || missed.medMom != null) {
    bits.push(`Momentum at lock was median ${numText(ran.medMom, 0)} on the runners and ${numText(missed.medMom, 0)} on the ones that did not run.`);
  }
  if (moved.length) bits.push(`Wallet names were stored for ${cohortOf(moved).named} of ${moved.length} migrated locks.`);
  return { pre: pre.length, moved: moved.length, still: still.length, clock, x15, x2, x3, x5, ran, missed, text: bits.filter(Boolean).join(" ") };
}

export type ScenarioId =
  | "curve-migrated"
  | "still-curve"
  | "late"
  | "fast"
  | "post-ran"
  | "chasing-died"
  | "dip-recover"
  | "micro-ran"
  | "relock"
  | "pro-ran";

export type Scenario = {
  id: ScenarioId;
  title: string;
  lede: string;
  count: number;
  base: number;
  win: number;
  open: number;
  loss: number;
  x15: number;
  x2: number;
  x3: number;
  x5: number;
  mints: string[];
};

function hits(rows: PlayToken[]) {
  const clean = rows.filter((r) => !r.suspect);
  const n = (x: number) => clean.filter((r) => (r.peakX ?? 0) >= x).length;
  return {
    x15: n(1.5),
    x2: n(2),
    x3: n(3),
    x5: n(5),
    win: clean.filter((r) => r.outcome === "win").length,
    open: clean.filter((r) => r.outcome === "open").length,
    loss: clean.filter((r) => r.outcome === "loss").length,
  };
}

function scenario(id: ScenarioId, title: string, lede: string, rows: PlayToken[], base: number): Scenario {
  const h = hits(rows);
  return {
    id, title, lede, count: rows.length, base, ...h,
    mints: [...rows].sort((a, b) => (b.peakX ?? 0) - (a.peakX ?? 0) || b.lockAt - a.lockAt).map((r) => r.mint),
  };
}

export function scenarios(rows: PlayToken[]): Scenario[] {
  const pre = rows.filter((r) => r.mig === "pre");
  const moved = pre.filter((r) => r.migrated);
  const wins = (r: PlayToken) => r.outcome === "win" && !r.suspect && r.hoursToPeak != null && r.hoursToPeak >= 0;
  return [
    scenario("curve-migrated", "On curve, then migrated", "Locked on the bonding curve and later graduated. The question is what changed between the lock, the migration and the peak.", moved, pre.length),
    scenario("still-curve", "Still on the curve", "Locked before migration and the token is still on the curve.", pre.filter((r) => !r.migrated), pre.length),
    scenario("late", "Late runners", "Hit 2x and the peak landed 6h or more after the lock. Momentum under 89 tended to peak late.", rows.filter((r) => wins(r) && r.peakBucket === "h6"), rows.length),
    scenario("fast", "Fast runners", "Hit 2x and peaked inside the first hour. High momentum at lock tended to peak here, then die.", rows.filter((r) => wins(r) && r.peakBucket === "lt1"), rows.length),
    scenario("post-ran", "Locked after migration and ran", "Already graduated at the lock, then reached 2x.", rows.filter((r) => r.mig === "post" && (r.peakX ?? 0) >= 2 && !r.suspect), rows.filter((r) => r.mig === "post").length),
    scenario("chasing-died", "Chasing locks that died", "Momentum at lock was 89 or more, and the token never hit 2x and is now at or under 0.15x (or under $5K).", rows.filter((r) => r.verdict === "chasing" && r.outcome === "loss"), rows.filter((r) => r.verdict === "chasing").length),
    scenario("dip-recover", "Dipped 50%+, then 2x", "A stored lifecycle dip or giveback of at least 50% off the running peak, then a later 2x.", rows.filter((r) => r.dipRecover && !r.suspect), rows.length),
    scenario("micro-ran", "Locked under $20K and ran", "Entry market cap under $20K and a later 2x, ignoring suspect ticks.", rows.filter((r) => r.mcBand === "u20" && (r.peakX ?? 0) >= 2 && !r.suspect), rows.filter((r) => r.mcBand === "u20").length),
    scenario("relock", "Re-locks", "The lock row is marked as a re-lock. Peak is still measured from this lock's entry.", rows.filter((r) => r.relock), rows.length),
    scenario("pro-ran", "Pro alert and ran", "A stored pro suggested-alert, and the lock reached 2x.", rows.filter((r) => r.pro && (r.peakX ?? 0) >= 2 && !r.suspect), rows.filter((r) => r.pro).length),
  ];
}

export type PlayNote = {
  id: number;
  scope: "token" | "board";
  mint: string | null;
  body: string;
  tag: string | null;
  topic: string | null;
  createdAt: number;
  updatedAt: number;
};

export type PlaygroundPayload = {
  tokens: PlayToken[];
  notes: PlayNote[];
  reviews: Record<string, { mint: string; status: string; walletSupplyPct: number | null; safeLiquidity: boolean | null; note: string | null }>;
  loadedAt: number;
};
