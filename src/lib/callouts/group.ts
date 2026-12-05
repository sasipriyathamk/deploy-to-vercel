/**
 * Callout candidate grouping. Pure and client-safe. DISPLAY ONLY: nothing here feeds confidence, locks, Intel or alerts.
 * Deliberately NOT used as filters or ranking boosts: bundler share and confidence above 85 (backtest: neither helped; P=NIS ran 29.8x at 51-55% bundled).
 */
export const ALLOWED_MAX_ENTRY_MCAP = 50_000;
export const ALLOWED_MIN_CONF = 80;
export const ALLOWED_MIN_MOMENTUM = 60;
export const WATCH_MIN_KOL = 3;
export const WATCH_MIN_SMART = 60;
export const EXCLUDE_BELOW_LOCK_PCT = 50;

/** Backtest from /workspace/keel-review/callouts/BUILD_SPEC.md (136 locks since the wipe, buy at lock). Shown as context beside live numbers. */
export const BACKTEST = {
  allowed: { n: 35, peak2x: 26, twoXFirst: 23, hit50First: 63, dead: 71 },
  watch: { n: 71, peak2x: 4, twoXFirst: 4, hit50First: 15, dead: 1 },
  strong: { n: 5, peak2x: 60, twoXFirst: 60, hit50First: 40, dead: 40 },
  all: { n: 136, peak2x: 10, twoXFirst: 9, hit50First: 32, dead: 23 },
};

export type CalloutInput = {
  conf: number | null;
  entryMcap: number | null;
  curMcap: number | null;
  momentum: number | null;
  archetype: string | null;
  pumpfun: boolean;
  kol: number | null;
  smart: number | null;
  relock: boolean;
  boosted: boolean;
  stage: string | null;
};

export type CalloutGroup = "strong" | "allowed" | "watch" | "excluded";

export type Verdict = {
  group: CalloutGroup;
  /** Why it is excluded (or fails Allowed). Empty for allowed / watch / strong. */
  reasons: string[];
  watchType: boolean;
  allowedAtLock: boolean;
};

const usd = (n: number) => `$${(n / 1000).toFixed(0)}k`;

export function belowLockPct(i: Pick<CalloutInput, "entryMcap" | "curMcap">): number | null {
  if (!i.entryMcap || i.entryMcap <= 0 || i.curMcap == null) return null;
  return (1 - i.curMcap / i.entryMcap) * 100;
}

export function classify(i: CalloutInput): Verdict {
  const watchType = (i.kol ?? 0) >= WATCH_MIN_KOL || (i.smart ?? 0) >= WATCH_MIN_SMART;
  const fresh = i.archetype === "fresh";
  const entryOk = i.entryMcap != null && i.entryMcap < ALLOWED_MAX_ENTRY_MCAP;
  // Lock-time criteria only (no live state): used for the group's own track record.
  const allowedAtLock =
    fresh && i.pumpfun && !i.relock && !i.boosted && (i.conf ?? 0) >= ALLOWED_MIN_CONF && entryOk && (i.momentum ?? 0) >= ALLOWED_MIN_MOMENTUM;

  const reasons: string[] = [];
  if (i.archetype === "revival") reasons.push("revival lock");
  if (i.archetype !== "fresh" && i.archetype !== "revival" && i.entryMcap != null && i.entryMcap >= ALLOWED_MAX_ENTRY_MCAP) reasons.push(`not fresh, locked above ${usd(ALLOWED_MAX_ENTRY_MCAP)}`);
  if (i.relock) reasons.push("re-lock");
  if (i.boosted) reasons.push("DexScreener-boosted");
  if (i.stage === "dead") reasons.push("stage dead");
  const below = belowLockPct(i);
  if (below != null && below > EXCLUDE_BELOW_LOCK_PCT) reasons.push(`${below.toFixed(0)}% below lock`);
  if (reasons.length) return { group: "excluded", reasons, watchType, allowedAtLock };

  if (allowedAtLock) return { group: watchType ? "strong" : "allowed", reasons: [], watchType, allowedAtLock };
  if (watchType) return { group: "watch", reasons: [], watchType, allowedAtLock };

  const miss: string[] = [];
  if (!fresh) miss.push("not a fresh launch");
  if (fresh && !i.pumpfun) miss.push("not pump.fun");
  if ((i.conf ?? 0) < ALLOWED_MIN_CONF) miss.push(`conf ${i.conf ?? "?"} < ${ALLOWED_MIN_CONF}`);
  if (!entryOk) miss.push(`entry above ${usd(ALLOWED_MAX_ENTRY_MCAP)}`);
  if ((i.momentum ?? 0) < ALLOWED_MIN_MOMENTUM) miss.push(`momentum ${i.momentum ?? "?"} < ${ALLOWED_MIN_MOMENTUM}`);
  return { group: "excluded", reasons: miss.length ? [`doesn't meet filter: ${miss.join(", ")}`] : ["doesn't meet filter"], watchType, allowedAtLock };
}

export const GROUP_LABEL: Record<CalloutGroup, string> = { strong: "Strong", allowed: "Allowed", watch: "Watch only", excluded: "Excluded" };
