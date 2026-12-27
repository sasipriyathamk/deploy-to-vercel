import { opportunity } from "./opportunity.mjs";
/** Server-side Keel v3 risk-first forecast engine (read-only, zero DB writes).
 *  Reconstructs lifecycle archetype strictly at t0 from pair_created_at (never live lifecycle labels).
 *  Excludes dex_paid completely. Fail-soft on missing inputs.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { FORECAST_MODEL_V3, type DipDepthRow, type LogisticModel, type QuantileBucket, type WaveStageRow } from "./model-v3";

export type ConfidenceLevel = "high" | "medium" | "low";
export type ArchetypeAtT0 = "fresh" | "young" | "revival" | "unknown";

export interface ForecastChartPoint {
  t: number;
  mc: number;
}

export interface TokenForecastInput {
  mint: string;
  observedAt: number | null;
  lockAt: number | null;
  pairCreatedAt: number | null;
  obsCount: number;
  priceUsd: number | null;
  mcapUsd: number | null;
  liqUsd: number | null;
  confidence: number | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  holderCount: number | null;
  bundlerRate: number | null;
  insiderRate: number | null;
  devHoldRate: number | null;
  top10Rate: number | null;
  buyPressure: number | null;
  volMcap: number | null;
  change1h: number | null;
  intelWalletsAtT0: number;
  chart: ForecastChartPoint[];
}

export interface HorizonRisk {
  horizon: "1h" | "6h" | "24h";
  pDrop70: number;
  pSurvival: number;
  n: number;
  confidence: ConfidenceLevel;
  drifting?: boolean;
}

export interface ConfirmedDipForecast {
  active: boolean;
  recoveredAlready: boolean;
  depthPct: number;
  depthBucket: string;
  troughMc: number;
  priorHighMc: number;
  confirmedAt: number;
  pReturnPriorHigh: number;
  tableReturnRate: number;
  tableNewHighRate: number;
  medianRecoveryMin: number;
  n: number;
  confidence: ConfidenceLevel;
}

export interface DrawdownHorizon {
  horizon: "1h" | "6h" | "24h";
  p10: number;
  p50: number;
  p90: number;
  n: number;
  confidence: ConfidenceLevel;
  bucketLabel: string;
}

export interface TokenForecastV3 {
  outlook?: ReturnType<typeof opportunity>;
  status: "ok" | "insufficient_data";
  mint: string;
  forecastAt: string | null;
  modelVersion: string;
  trainingWindow: readonly [string, string];
  archetypeAtT0: ArchetypeAtT0;
  obsCount: number;
  risk1h: HorizonRisk | null;
  risk6h: HorizonRisk | null;
  risk24h: HorizonRisk | null;
  dipRecovery: ConfirmedDipForecast | null;
  drawdown: { h1: DrawdownHorizon; h6: DrawdownHorizon; h24: DrawdownHorizon } | null;
  intelSignal: {
    active: boolean;
    walletsAtT0: number;
    minWallets: number;
    rate: number;
    baseRate: number;
    lift: number;
    liftCi95: readonly [number, number];
    n: number;
    confidence: ConfidenceLevel;
  };
  waves: {
    expectedWaves: number;
    archetype: ArchetypeAtT0;
    n: number;
    confidence: ConfidenceLevel;
  } | null;
  overallConfidence: ConfidenceLevel;
  dataGaps: string[];
}

function clamp01(v: number): number {
  return Math.max(0.01, Math.min(0.99, v));
}

function sigmoid(z: number): number {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

function applyIsotonic(raw: number, knots?: readonly (readonly [number, number])[]): number {
  if (!knots || knots.length === 0) return clamp01(raw);
  if (raw <= knots[0]![0]) return clamp01(knots[0]![1]);
  const last = knots[knots.length - 1]!;
  if (raw >= last[0]) return clamp01(last[1]);
  for (let i = 1; i < knots.length; i++) {
    const [x0, y0] = knots[i - 1]!;
    const [x1, y1] = knots[i]!;
    if (raw <= x1) {
      if (x1 <= x0) return clamp01(y1);
      const t = (raw - x0) / (x1 - x0);
      return clamp01(y0 + t * (y1 - y0));
    }
  }
  return clamp01(last[1]);
}

function scoreLogistic(model: LogisticModel, x: (number | null)[]): number {
  let z = model.bias;
  for (let i = 0; i < model.weights.length; i++) {
    const raw = x[i];
    const v = raw == null || !Number.isFinite(raw) ? model.medians[i]! : raw;
    const sd = model.stds[i]! || 1;
    const stdv = (v - model.means[i]!) / sd;
    z += stdv * model.weights[i]!;
  }
  const p = sigmoid(z);
  return applyIsotonic(p, model.isotonicKnots);
}

function confFromN(n: number, missingCoreCount: number): ConfidenceLevel {
  if (n < 100 || missingCoreCount >= 4) return "low";
  if (n >= 300 && missingCoreCount === 0) return "high";
  return "medium";
}

export function reconstructArchetypeAtT0(t0Ms: number | null, pairCreatedMs: number | null): ArchetypeAtT0 {
  if (t0Ms == null || pairCreatedMs == null) return "unknown";
  const ageMin = (t0Ms - pairCreatedMs) / 60_000;
  if (!Number.isFinite(ageMin) || ageMin < 0) return "unknown";
  if (ageMin < 1_440) return "fresh";
  if (ageMin < 43_200) return "young";
  return "revival";
}

function depthRowFor(depthPct: number): DipDepthRow {
  const rows = FORECAST_MODEL_V3.dipRecovery.byDepth;
  if (depthPct < 35) return rows[0]!;
  if (depthPct < 50) return rows[1]!;
  if (depthPct < 70) return rows[2]!;
  return rows[3]!;
}

/** Detect the most recent confirmed dip (>=25% off running high AND >=5% bounce off trough). */
function detectConfirmedDip(
  chart: ForecastChartPoint[],
  startMs: number | null,
  latestConf: number,
  logMc: number,
  arch: ArchetypeAtT0,
): ConfirmedDipForecast | null {
  const pts = chart
    .filter((p) => p.mc > 0 && (startMs == null || p.t >= startMs))
    .sort((a, b) => a.t - b.t);
  if (pts.length < 3) return null;

  const tStart = pts[0]!.t;
  let runHi = pts[0]!.mc;
  let inDd = false;
  let troughMc = runHi;
  let latestConfirmed: {
    depthPct: number;
    troughMc: number;
    priorHighMc: number;
    confirmedAt: number;
    confirmedIdx: number;
  } | null = null;

  for (let i = 1; i < pts.length; i++) {
    const v = pts[i]!.mc;
    if (!inDd) {
      if (v > runHi) {
        runHi = v;
      } else if ((runHi - v) / runHi >= 0.25) {
        inDd = true;
        troughMc = v;
      }
    } else {
      if (v < troughMc) {
        troughMc = v;
      } else if (v >= troughMc * 1.05) {
        const depthPct = ((runHi - troughMc) / runHi) * 100;
        latestConfirmed = {
          depthPct,
          troughMc,
          priorHighMc: runHi,
          confirmedAt: pts[i]!.t,
          confirmedIdx: i,
        };
        inDd = false;
        runHi = v;
      }
    }
  }

  if (!latestConfirmed) return null;
  const after = pts.slice(latestConfirmed.confirmedIdx);
  const recoveredAlready = after.some((p) => p.mc >= latestConfirmed!.priorHighMc);
  const tConfMin = Math.max(0, (latestConfirmed.confirmedAt - tStart) / 60_000);
  const dipFeat = [
    latestConfirmed.depthPct,
    Math.log1p(tConfMin),
    latestConf,
    logMc,
    arch === "fresh" ? 1 : 0,
    arch === "revival" ? 1 : 0,
  ];
  const pReturn = scoreLogistic(FORECAST_MODEL_V3.dipRecovery.logreg as unknown as LogisticModel, dipFeat);
  const depthRow = depthRowFor(latestConfirmed.depthPct);
  const dipConf: ConfidenceLevel = depthRow.n >= 300 ? "high" : depthRow.n >= 100 ? "medium" : "low";

  return {
    active: !recoveredAlready,
    recoveredAlready,
    depthPct: latestConfirmed.depthPct,
    depthBucket: depthRow.depth,
    troughMc: latestConfirmed.troughMc,
    priorHighMc: latestConfirmed.priorHighMc,
    confirmedAt: latestConfirmed.confirmedAt,
    pReturnPriorHigh: pReturn,
    tableReturnRate: depthRow.p_ret_hi,
    tableNewHighRate: depthRow.p_new_hi,
    medianRecoveryMin: depthRow.med_rec_min,
    n: depthRow.n,
    confidence: dipConf,
  };
}

function pickDrawdown(horizon: "1h" | "6h" | "24h", arch: ArchetypeAtT0, mcGe100k: boolean): DrawdownHorizon {
  const tbl = FORECAST_MODEL_V3.drawdownQuantiles[horizon] as Record<string, QuantileBucket>;
  const key = `${arch}_${mcGe100k ? "hi" : "lo"}`;
  const bucket = tbl[key] ?? tbl[arch] ?? tbl.global!;
  const label = tbl[key]
    ? `${arch}, ${mcGe100k ? "≥$100k" : "<$100k"}`
    : tbl[arch]
      ? arch
      : "all locks";
  return {
    horizon,
    p10: bucket.p10,
    p50: bucket.p50,
    p90: bucket.p90,
    n: bucket.n,
    confidence: bucket.n >= 300 ? "high" : bucket.n >= 100 ? "medium" : "low",
    bucketLabel: label,
  };
}

export function computeTokenForecastV3(input: TokenForecastInput): TokenForecastV3 {
  const gaps: string[] = [];
  if (input.obsCount < 1 || input.observedAt == null) gaps.push("no score history observations");
  if (input.mcapUsd == null || input.mcapUsd <= 0) gaps.push("missing market cap");
  if (input.confidence == null) gaps.push("missing confidence score");
  if (input.pairCreatedAt == null) gaps.push("pair_created_at unavailable (stage=unknown)");
  if (input.volMcap == null) gaps.push("vol/mcap missing (imputed)");
  if (input.bundlerRate == null) gaps.push("bundler rate missing (imputed)");
  if (input.change1h == null) gaps.push("1h change missing (imputed)");
  if (input.buyPressure == null) gaps.push("buy pressure missing (imputed)");

  const refT0 = input.lockAt ?? input.observedAt;
  const arch = reconstructArchetypeAtT0(refT0, input.pairCreatedAt);
  const intelRule = FORECAST_MODEL_V3.intelUpsideRule;
  const intelSignal = {
    active: input.intelWalletsAtT0 >= intelRule.minWallets,
    walletsAtT0: input.intelWalletsAtT0,
    minWallets: intelRule.minWallets,
    rate: intelRule.rate,
    baseRate: intelRule.baseRate,
    lift: intelRule.lift,
    liftCi95: intelRule.liftCi95,
    n: intelRule.n,
    confidence: "high" as ConfidenceLevel,
  };

  if (input.obsCount < 1 || input.observedAt == null || input.mcapUsd == null || input.mcapUsd <= 0 || input.confidence == null) {
    return {
      status: "insufficient_data",
      mint: input.mint,
      forecastAt: input.observedAt ? new Date(input.observedAt).toISOString() : null,
      modelVersion: FORECAST_MODEL_V3.modelVersion,
      trainingWindow: FORECAST_MODEL_V3.trainingWindow,
      archetypeAtT0: arch,
      obsCount: input.obsCount,
      risk1h: null,
      risk6h: null,
      risk24h: null,
      dipRecovery: null,
      drawdown: null,
      intelSignal,
      waves: null,
      overallConfidence: "low",
      dataGaps: gaps,
    };
  }

  const mc0 = input.mcapUsd;
  const liq0 = input.liqUsd != null && input.liqUsd >= 0 ? input.liqUsd : null;
  if (liq0 == null) gaps.push("Liquidity unavailable, median imputed");
  const paMin = refT0 != null && input.pairCreatedAt != null && refT0 >= input.pairCreatedAt
    ? (refT0 - input.pairCreatedAt) / 60_000
    : null;
  const mcGe100k = mc0 >= 100_000;

  const features: (number | null)[] = [
    Math.log1p(mc0),
    liq0 == null ? null : Math.log1p(liq0),
    liq0 != null && mc0 > 0 ? Math.min(liq0 / mc0, 5.0) : null,
    input.confidence,
    input.safety,
    input.momentum,
    input.flow,
    input.holderCount != null && input.holderCount >= 0 ? Math.log1p(input.holderCount) : null,
    input.bundlerRate,
    input.insiderRate,
    input.devHoldRate,
    input.top10Rate,
    input.volMcap,
    input.buyPressure,
    input.change1h,
    paMin != null ? Math.log1p(paMin) : null,
    arch === "fresh" ? 1 : 0,
    arch === "young" ? 1 : 0,
    arch === "revival" ? 1 : 0,
    mcGe100k ? 1 : 0,
    input.volMcap != null && input.volMcap >= 2.0 ? 1 : 0,
    input.bundlerRate != null && input.bundlerRate >= 0.2 ? 1 : 0,
    input.intelWalletsAtT0,
  ];

  const missingCoreCount = [input.volMcap, input.bundlerRate, input.change1h, input.buyPressure, paMin, liq0, input.safety, input.momentum, input.flow, input.holderCount, input.insiderRate, input.devHoldRate, input.top10Rate].filter((v) => v == null).length;

  const m1 = FORECAST_MODEL_V3.drop70_1h as unknown as LogisticModel;
  const m6 = FORECAST_MODEL_V3.drop70_6h as unknown as LogisticModel;
  const m24 = FORECAST_MODEL_V3.drop70_24h as unknown as LogisticModel;

  const raw1 = scoreLogistic(m1, features);
  const p6 = scoreLogistic(m6, features);
  const p1 = Math.min(raw1,p6);
  const p24 = Math.max(p6,scoreLogistic(m24, features));

  const risk1h: HorizonRisk = { horizon: "1h", pDrop70: p1, pSurvival: 1 - p1, n: m1.n, confidence: confFromN(m1.n, missingCoreCount) };
  const risk6h: HorizonRisk = { horizon: "6h", pDrop70: p6, pSurvival: 1 - p6, n: m6.n, confidence: confFromN(m6.n, missingCoreCount) };
  const risk24h: HorizonRisk = { horizon: "24h", pDrop70: p24, pSurvival: 1 - p24, n: m24.n, confidence: "low", drifting: true };

  const dipRecovery = detectConfirmedDip(input.chart.filter(p => p.t <= input.observedAt!), input.lockAt, input.confidence, Math.log1p(mc0), arch);

  const drawdown = {
    h1: pickDrawdown("1h", arch, mcGe100k),
    h6: pickDrawdown("6h", arch, mcGe100k),
    h24: pickDrawdown("24h", arch, mcGe100k),
  };

  const waveMap = FORECAST_MODEL_V3.wavesMarkov as Record<string, WaveStageRow>;
  const wRow = waveMap[arch] ?? waveMap.unknown!;
  const waves = {
    expectedWaves: wRow.expected_waves,
    archetype: arch,
    n: wRow.n,
    confidence: (wRow.n >= 300 ? "medium" : "low") as ConfidenceLevel,
  };

  return {
    outlook: opportunity([mc0,liq0,input.momentum,input.buyPressure,input.volMcap,input.change1h,input.confidence], input.observedAt,input.lockAt,Date.now()),
    status: "ok",
    mint: input.mint,
    forecastAt: new Date(input.observedAt).toISOString(),
    modelVersion: FORECAST_MODEL_V3.modelVersion,
    trainingWindow: FORECAST_MODEL_V3.trainingWindow,
    archetypeAtT0: arch,
    obsCount: input.obsCount,
    risk1h,
    risk6h,
    risk24h,
    dipRecovery,
    drawdown,
    intelSignal,
    waves,
    overallConfidence: confFromN(m6.n, missingCoreCount),
    dataGaps: gaps,
  };
}

/** Single light read-only query (~1 KB) for one token's forecast features. Never writes to DB. */
export async function loadTokenForecast(
  db: Pick<AppDb, "execute">,
  mint: string,
  lockAt: number | null,
  chart: ForecastChartPoint[],
): Promise<TokenForecastV3> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    WITH latest AS (
      SELECT observed_at, price_usd, mcap_usd, liq_usd, confidence, safety, momentum, flow,
             holder_count, bundler_rate, insider_rate, dev_hold_rate, top10_rate,
             buy_pressure, vol_mcap, change_1h
      FROM token_score_history
      WHERE mint = ${mint} AND observed_at<=now() AND price_usd > 0 AND mcap_usd > 0
      ORDER BY observed_at DESC,id DESC
      LIMIT 1
    ),
    cnt AS (
      SELECT count(*)::int AS obs_count FROM token_score_history WHERE mint = ${mint} AND observed_at<=now() AND price_usd > 0
    ),
    mi AS (
      SELECT COALESCE(max(wallet_count), 0)::int AS intel_wallets
      FROM multi_intel
      WHERE mint = ${mint}
        AND reached_at <= least((select observed_at from latest),coalesce(to_timestamp(${lockAt == null ? null : lockAt / 1000.0}::float8),now()))
    )
    SELECT t.pair_created_at, cnt.obs_count, mi.intel_wallets, l.*
    FROM tokens t
    CROSS JOIN cnt
    CROSS JOIN mi
    LEFT JOIN latest l ON true
    WHERE t.mint = ${mint}
    LIMIT 1
  `));

  const r = rows[0];
  if (!r) {
    return computeTokenForecastV3({
      mint,
      observedAt: null,
      lockAt,
      pairCreatedAt: null,
      obsCount: 0,
      priceUsd: null,
      mcapUsd: null,
      liqUsd: null,
      confidence: null,
      safety: null,
      momentum: null,
      flow: null,
      holderCount: null,
      bundlerRate: null,
      insiderRate: null,
      devHoldRate: null,
      top10Rate: null,
      buyPressure: null,
      volMcap: null,
      change1h: null,
      intelWalletsAtT0: 0,
      chart,
    });
  }

  return computeTokenForecastV3({
    mint,
    observedAt: asDate(r.observed_at)?.getTime() ?? null,
    lockAt,
    pairCreatedAt: asDate(r.pair_created_at)?.getTime() ?? null,
    obsCount: Number(r.obs_count ?? 0),
    priceUsd: asNumber(r.price_usd),
    mcapUsd: asNumber(r.mcap_usd),
    liqUsd: asNumber(r.liq_usd),
    confidence: asNumber(r.confidence),
    safety: asNumber(r.safety),
    momentum: asNumber(r.momentum),
    flow: asNumber(r.flow),
    holderCount: asNumber(r.holder_count),
    bundlerRate: asNumber(r.bundler_rate),
    insiderRate: asNumber(r.insider_rate),
    devHoldRate: asNumber(r.dev_hold_rate),
    top10Rate: asNumber(r.top10_rate),
    buyPressure: asNumber(r.buy_pressure),
    volMcap: asNumber(r.vol_mcap),
    change1h: asNumber(r.change_1h),
    intelWalletsAtT0: Number(r.intel_wallets ?? 0),
    chart,
  });
}
