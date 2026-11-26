/**
 * Cap-tier token scoring. Wallet source is discovery only — never a score weight.
 * Live score can move after a Conf80 lock; the lock row's entry score stays frozen.
 */

export type CapTier = "low" | "mid" | "high";

export const INTERESTING_SCORE = 60;
export const LOW_CAP_USD = 80_000;
export const HIGH_CAP_USD = 500_000;

export function capTierOf(mcUsd: number | null | undefined, entryMcUsd?: number | null): CapTier {
  const live = mcUsd != null && Number.isFinite(mcUsd) && mcUsd > 0 ? mcUsd : null;
  const entry = entryMcUsd != null && Number.isFinite(entryMcUsd) && entryMcUsd > 0 ? entryMcUsd : null;
  const mc = live ?? entry;
  if (mc == null) return "mid";
  if (mc < LOW_CAP_USD) return "low";
  if (mc < HIGH_CAP_USD) return "mid";
  return "high";
}

export const CAP_TIER_LABEL: Record<CapTier, string> = {
  low: "Low cap",
  mid: "Mid cap",
  high: "High cap",
};

export type ScoreInput = {
  liqUsd: number | null;
  volM5: number | null;
  volH1: number | null;
  volH24?: number | null;
  buysM5: number | null;
  sellsM5: number | null;
  buysH1: number | null;
  sellsH1: number | null;
  topHolderPct: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
  rugcheckNormalised: number | null;
  rugRugged?: boolean | null;
  lpLockedPct?: number | null;
  rugInsider?: boolean | null;
  entryAt: Date | null;
  now: Date;
  venue: string | null;
  graduated: boolean;
  lastPriceUsd: number | null;
  athPriceUsd: number | null;
  mcUsd?: number | null;
  entryMcUsd?: number | null;
  recentVolM5?: number[] | null;
  locked?: boolean;
  lifecycleStage?: string | null;
};

export type ScoreBreakdown = {
  base: number;
  liquidity: number;
  volume: number;
  buyPressure: number;
  holders: number;
  authorities: number;
  rugcheck: number;
  age: number;
  venue: number;
  drawdown: number;
  postEntry: number;
  capTier: CapTier;
  total: number;
};

export const SCORE_FACTORS: { key: keyof Omit<ScoreBreakdown, "total" | "capTier" | "base">; label: string }[] = [
  { key: "liquidity", label: "Liquidity" },
  { key: "volume", label: "Volume" },
  { key: "buyPressure", label: "Buy pressure" },
  { key: "holders", label: "Holders" },
  { key: "authorities", label: "Authorities" },
  { key: "rugcheck", label: "RugCheck" },
  { key: "age", label: "Age" },
  { key: "venue", label: "Venue" },
  { key: "drawdown", label: "Drawdown" },
  { key: "postEntry", label: "Post-entry" },
];

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function liqMcRatio(liq: number, mc: number | null): number | null {
  if (mc == null || !(mc > 0)) return null;
  return liq / mc;
}

/** Low: Liq/MC. Mid/High: Liq/MC plus an absolute floor. */
function liquidityPoints(liq: number | null, mc: number | null, tier: CapTier): number {
  if (liq == null || !Number.isFinite(liq)) return 0;
  if (liq <= 0) return -6;
  const liqMc = liqMcRatio(liq, mc);

  if (tier === "low") {
    if (liqMc != null) {
      if (liqMc >= 0.2) return 12;
      if (liqMc >= 0.1) return 9;
      if (liqMc >= 0.05) return 6;
      if (liqMc >= 0.02) return 2;
      return -3;
    }
    if (liq >= 8_000) return 8;
    if (liq >= 3_000) return 5;
    if (liq >= 800) return 2;
    return -4;
  }

  if (tier === "mid") {
    const floor = liq >= 15_000 ? 4 : liq >= 8_000 ? 2 : liq >= 5_000 ? 0 : liq >= 2_000 ? -3 : -6;
    const rel = liqMc == null ? 0 : liqMc >= 0.12 ? 8 : liqMc >= 0.06 ? 5 : liqMc >= 0.03 ? 2 : -2;
    return clamp(floor + rel, -8, 12);
  }

  const floor = liq >= 50_000 ? 5 : liq >= 25_000 ? 3 : liq >= 15_000 ? 0 : liq >= 8_000 ? -3 : -8;
  const rel = liqMc == null ? 0 : liqMc >= 0.08 ? 7 : liqMc >= 0.04 ? 4 : liqMc >= 0.02 ? 1 : -3;
  return clamp(floor + rel, -10, 12);
}

/**
 * Low: Vol(1h)/MC turnover and 5m vs 1h pace; dead 5m flow is punished quickly.
 * Mid: sustained absolute volume plus turnover.
 * High: Vol(1h) vs Vol(24h)/24 wake-up, plus a stricter absolute floor.
 */
function volumePoints(
  volM5: number | null,
  volH1: number | null,
  volH24: number | null,
  mc: number | null,
  tier: CapTier,
): number {
  const h1 = volH1 != null && Number.isFinite(volH1) ? volH1 : null;
  const m5 = volM5 != null && Number.isFinite(volM5) ? volM5 : null;
  const h24 = volH24 != null && Number.isFinite(volH24) ? volH24 : null;
  if (h1 == null && m5 == null) return 0;

  const turnover = h1 != null && mc != null && mc > 0 ? h1 / mc : null;
  const hourPace = h1 != null && h1 > 0 && m5 != null ? (m5 * 12) / h1 : null;

  if (tier === "low") {
    if ((m5 != null && m5 < 20) && (h1 == null || h1 < 400)) return -6;
    if (m5 != null && m5 < 30 && (h1 == null || h1 < 800)) return -3;
    let pts = 0;
    if (turnover != null) {
      if (turnover >= 0.6) pts += 10;
      else if (turnover >= 0.25) pts += 8;
      else if (turnover >= 0.1) pts += 5;
      else if (turnover >= 0.04) pts += 2;
      else pts -= 2;
    } else if (h1 != null) {
      if (h1 >= 15_000) pts += 8;
      else if (h1 >= 4_000) pts += 5;
      else if (h1 > 0) pts += 1;
      else pts -= 3;
    }
    if (hourPace != null) {
      if (hourPace >= 1.6) pts += 3;
      else if (hourPace >= 0.8) pts += 1;
      else if (hourPace < 0.25 && (m5 ?? 0) < 80) pts -= 3;
    }
    return clamp(pts, -8, 13);
  }

  if (tier === "mid") {
    let pts = 0;
    if (h1 != null) {
      if (h1 >= 25_000) pts += 6;
      else if (h1 >= 8_000) pts += 4;
      else if (h1 >= 2_000) pts += 2;
      else if (h1 > 0) pts += 0;
      else pts -= 4;
    }
    if (turnover != null) {
      if (turnover >= 0.2) pts += 4;
      else if (turnover >= 0.08) pts += 2;
      else if (turnover < 0.02) pts -= 2;
    }
    if (hourPace != null && hourPace >= 1.4) pts += 1;
    return clamp(pts, -6, 12);
  }

  let pts = 0;
  if (h1 != null) {
    if (h1 >= 80_000) pts += 6;
    else if (h1 >= 25_000) pts += 4;
    else if (h1 >= 8_000) pts += 1;
    else pts -= 3;
  }
  if (h1 != null && h24 != null && h24 > 0) {
    const wake = h1 / (h24 / 24);
    if (wake >= 3) pts += 5;
    else if (wake >= 1.5) pts += 3;
    else if (wake < 0.6) pts -= 3;
  }
  if (turnover != null) {
    if (turnover >= 0.08) pts += 2;
    else if (turnover < 0.01) pts -= 2;
  }
  return clamp(pts, -8, 13);
}

function buyShare(b: number | null, s: number | null): number | null {
  if (b == null || s == null) return null;
  const t = b + s;
  if (t <= 0) return null;
  return b / t;
}

function blendedBuyShare(
  buysM5: number | null,
  sellsM5: number | null,
  buysH1: number | null,
  sellsH1: number | null,
): number | null {
  const s5 = buyShare(buysM5, sellsM5);
  const s1 = buyShare(buysH1, sellsH1);
  if (s5 != null && s1 != null) return 0.4 * s5 + 0.6 * s1;
  return s1 ?? s5;
}

/** 5m (40%) + 1h (60%) so two stray 5m sells cannot swing the score 5–10 points. */
function pressurePoints(
  buysM5: number | null,
  sellsM5: number | null,
  buysH1: number | null,
  sellsH1: number | null,
  volM5: number | null,
  tier: CapTier,
): number {
  const s5 = buyShare(buysM5, sellsM5);
  const s1 = buyShare(buysH1, sellsH1);
  const share = blendedBuyShare(buysM5, sellsM5, buysH1, sellsH1);
  if (share == null) return 0;

  if (tier === "low") {
    const tx5 = (buysM5 ?? 0) + (sellsM5 ?? 0);
    if (tx5 <= 2 && (volM5 == null || volM5 < 50) && (s1 == null || s1 < 0.55)) return -4;
    if (share >= 0.7) return 7;
    if (share >= 0.55) return 4;
    if (share >= 0.45) return 1;
    if (share >= 0.35) return -1;
    return -5;
  }

  if (tier === "mid") {
    const twoSided = s1 != null && s1 >= 0.35 && s1 <= 0.75;
    const pts = share >= 0.65 ? 6 : share >= 0.5 ? 4 : share >= 0.4 ? 1 : share >= 0.3 ? -2 : -5;
    return twoSided ? pts + 2 : pts;
  }

  if (share >= 0.65) return 7;
  if (share >= 0.5) return 4;
  if (share >= 0.4) return 1;
  if (share >= 0.3) return -2;
  return -6;
}

function holderPoints(pct: number | null, tier: CapTier): number {
  if (pct == null || !Number.isFinite(pct)) return 5;
  if (tier === "high") {
    if (pct < 15) return 10;
    if (pct < 30) return 6;
    if (pct < 45) return 2;
    if (pct <= 60) return -3;
    return -8;
  }
  if (pct < 20) return 10;
  if (pct < 40) return 6;
  if (pct < 60) return 2;
  if (pct <= 80) return -3;
  return -6;
}

function authorityPoints(mint: boolean | null, freeze: boolean | null): number {
  if (mint == null && freeze == null) return 5;
  if (mint === true && freeze === true) return 10;
  if (mint === false && freeze === false) return 0;
  if (mint === false || freeze === false) return 3;
  return 7;
}

function rugPoints(
  normalised: number | null,
  rugged: boolean | null | undefined,
  lpLockedPct: number | null | undefined,
  insider: boolean | null | undefined,
): number {
  if (rugged === true) return -8;
  let pts = 4;
  if (normalised != null && Number.isFinite(normalised)) {
    if (normalised <= 10) pts = 10;
    else if (normalised <= 25) pts = 7;
    else if (normalised <= 40) pts = 4;
    else if (normalised <= 70) pts = 1;
    else pts = -4;
  }
  if (lpLockedPct != null && Number.isFinite(lpLockedPct)) {
    if (lpLockedPct >= 80) pts += 2;
    else if (lpLockedPct >= 50) pts += 1;
    else if (lpLockedPct < 10) pts -= 1;
  }
  if (insider === true) pts -= 3;
  return clamp(pts, -8, 12);
}

function agePoints(entryAt: Date | null, now: Date): number {
  if (!entryAt) return 3;
  const hours = (now.getTime() - entryAt.getTime()) / 3_600_000;
  if (hours < 1) return 8;
  if (hours < 6) return 5;
  if (hours < 24) return 3;
  if (hours < 72) return 1;
  return 0;
}

function venuePoints(venue: string | null, graduated: boolean, tier: CapTier): number {
  const v = (venue ?? "").toLowerCase();
  const listed = v.includes("raydium") || v.includes("meteora") || v.includes("orca") || v.includes("pumpswap");
  const pump = v.includes("pump");
  if (tier === "mid" || tier === "high") {
    if (graduated || listed) return 5;
    if (pump) return 1;
    return 2;
  }
  if (graduated) return 4;
  if (listed) return 3;
  if (pump) return 2;
  return 2;
}

function priceDrawdownPct(last: number | null, ath: number | null): number | null {
  if (last == null || ath == null || !(ath > 0) || !(last >= 0)) return null;
  return Math.max(0, (1 - last / ath) * 100);
}

/** Wider low-cap dip tolerance when buyers are active; tighter high-cap penalty. */
function drawdownPoints(
  last: number | null,
  ath: number | null,
  buysM5: number | null,
  sellsM5: number | null,
  buysH1: number | null,
  sellsH1: number | null,
  volM5: number | null,
  tier: CapTier,
): number {
  const dd = priceDrawdownPct(last, ath);
  if (dd == null) return 0;
  const share = blendedBuyShare(buysM5, sellsM5, buysH1, sellsH1);
  const buyersActive = (share != null && share >= 0.45) || (buysM5 ?? 0) >= 4;
  const deadFlow = volM5 != null && volM5 < 40 && (buysM5 ?? 0) + (sellsM5 ?? 0) <= 2;

  if (tier === "low") {
    if (dd < 20) return 0;
    if (dd < 35) return buyersActive && !deadFlow ? 0 : deadFlow ? -5 : -2;
    if (dd < 55) return buyersActive && !deadFlow ? -2 : deadFlow ? -7 : -4;
    if (dd < 80) return deadFlow ? -10 : -7;
    return -12;
  }
  if (tier === "mid") {
    if (dd < 20) return 0;
    if (dd < 35) return -3;
    if (dd < 55) return -6;
    if (dd < 80) return -9;
    return -12;
  }
  if (dd < 12) return 0;
  if (dd < 25) return -3;
  if (dd < 40) return -6;
  if (dd < 60) return -10;
  return -14;
}

function postEntryPoints(
  locked: boolean | undefined,
  recent: number[] | null | undefined,
  stage: string | null | undefined,
): number {
  if (!locked) return 0;
  let pts = 0;
  const series = (recent ?? []).filter((n) => Number.isFinite(n));
  if (series.length >= 3) {
    const first = (series[0]! + series[1]!) / 2;
    const last = (series[series.length - 2]! + series[series.length - 1]!) / 2;
    if (first > 0) {
      if (last >= first * 1.4) pts += 4;
      else if (last >= first * 1.1) pts += 2;
      else if (last <= first * 0.4) pts -= 5;
      else if (last <= first * 0.7) pts -= 3;
    }
  }
  if (stage === "survived_dip") pts += 3;
  else if (stage === "cooling") pts -= 2;
  else if (stage === "dead") pts -= 12;
  return clamp(pts, -14, 8);
}

export function scoreToken(input: ScoreInput): ScoreBreakdown {
  const mc =
    input.mcUsd != null && Number.isFinite(input.mcUsd) && input.mcUsd > 0
      ? input.mcUsd
      : input.entryMcUsd != null && Number.isFinite(input.entryMcUsd) && input.entryMcUsd > 0
        ? input.entryMcUsd
        : null;
  const tier = capTierOf(input.mcUsd, input.entryMcUsd);
  const breakdown: ScoreBreakdown = {
    base: 50,
    liquidity: liquidityPoints(input.liqUsd, mc, tier),
    volume: volumePoints(input.volM5, input.volH1, input.volH24 ?? null, mc, tier),
    buyPressure: pressurePoints(input.buysM5, input.sellsM5, input.buysH1, input.sellsH1, input.volM5, tier),
    holders: holderPoints(input.topHolderPct, tier),
    authorities: authorityPoints(input.mintRevoked, input.freezeRevoked),
    rugcheck: rugPoints(input.rugcheckNormalised, input.rugRugged, input.lpLockedPct, input.rugInsider),
    age: agePoints(input.entryAt, input.now),
    venue: venuePoints(input.venue, input.graduated, tier),
    drawdown: drawdownPoints(
      input.lastPriceUsd,
      input.athPriceUsd,
      input.buysM5,
      input.sellsM5,
      input.buysH1,
      input.sellsH1,
      input.volM5,
      tier,
    ),
    postEntry: postEntryPoints(input.locked, input.recentVolM5, input.lifecycleStage),
    capTier: tier,
    total: 0,
  };
  const raw =
    breakdown.base +
    breakdown.liquidity +
    breakdown.volume +
    breakdown.buyPressure +
    breakdown.holders +
    breakdown.authorities +
    breakdown.rugcheck +
    breakdown.age +
    breakdown.venue +
    breakdown.drawdown +
    breakdown.postEntry;
  breakdown.total = Math.max(0, Math.min(100, Math.round(raw)));
  return breakdown;
}
