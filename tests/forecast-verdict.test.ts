import { describe, expect, it } from "vitest";
import { commentaryCacheKey, commentaryInput, computeVerdict, validateCommentary, type VerdictLevel } from "@/lib/forecast/verdict";
import type { TokenForecastV3 } from "@/lib/forecast/compute-v3";

function fc(c6: number, c1: number, intel: number, conf: "high" | "medium" | "low" = "high"): TokenForecastV3 {
  const h = (horizon: "1h" | "6h" | "24h", p: number) => ({ horizon, pDrop70: p, pSurvival: 1 - p, n: 2000, confidence: conf });
  const dd = (horizon: "1h" | "6h" | "24h") => ({ horizon, p10: 0.1, p50: 0.4, p90: 0.95, n: 700, confidence: "high" as const, bucketLabel: "fresh, <$100k" });
  return {
    status: "ok", mint: "M", forecastAt: null, modelVersion: "v3", trainingWindow: ["a", "b"], archetypeAtT0: "fresh", obsCount: 10,
    risk1h: h("1h", c1), risk6h: h("6h", c6), risk24h: h("24h", 0.8), dipRecovery: null,
    drawdown: { h1: dd("1h"), h6: dd("6h"), h24: dd("24h") },
    intelSignal: { active: intel >= 3, walletsAtT0: intel, minWallets: 3, rate: 0.239, baseRate: 0.166, lift: 1.44, liftCi95: [1.22, 1.7], n: 402, confidence: "high" },
    waves: { expectedWaves: 1.3, archetype: "fresh", n: 787, confidence: "medium" }, overallConfidence: conf, dataGaps: [],
  };
}
const lvl = (f: TokenForecastV3): VerdictLevel | undefined => computeVerdict(f)?.level;

describe("forecast verdict", () => {
  it("maps risk to the four levels", () => {
    expect(lvl(fc(0.73, 0.27, 0))).toBe("ALERT");
    expect(lvl(fc(0.3, 0.16, 0))).toBe("ALERT");
    expect(lvl(fc(0.42, 0.08, 4))).toBe("CAUTIOUS");
    expect(lvl(fc(0.1, 0.02, 0, "low"))).toBe("CAUTIOUS");
    expect(lvl(fc(0.15, 0.02, 0))).toBe("CHILL");
    expect(lvl(fc(0.08, 0.01, 3))).toBe("CONFIDENT");
    expect(lvl({ ...fc(0.1, 0.01, 0), status: "insufficient_data" })).toBeUndefined();
  });
  it("cache key ignores tiny moves but changes with verdict", () => {
    const a = fc(0.15, 0.02, 0); const b = fc(0.151, 0.02, 0); const c = fc(0.27, 0.02, 0);
    const ka = commentaryCacheKey("M", commentaryInput(a, computeVerdict(a)!));
    expect(commentaryCacheKey("M", commentaryInput(b, computeVerdict(b)!))).toBe(ka);
    expect(commentaryCacheKey("M", commentaryInput(c, computeVerdict(c)!))).not.toBe(ka);
  });
  it("rejects invented numbers, verdict contradictions and intel mismatches", () => {
    const f = fc(0.42, 0.08, 4); const input = commentaryInput(f, computeVerdict(f)!);
    expect(validateCommentary("This token has a 42.4% chance of a 70% crash within 6 hours. Dips are not guaranteed to recover. Keep size small and be careful.", input)).toBeNull();
    expect(validateCommentary("This token has a 55% chance of a 70% crash within 6 hours. Keep size small and be careful here.", input)).toMatch(/invented_number/);
    expect(validateCommentary("This token looks confident and safe with a 42.4% crash chance. Hold it for a long run up.", input)).toBe("contradicts_verdict");
    expect(validateCommentary("Crash chance is 42.4% within 6 hours. There is no validated upside signal, so stay small.", input)).toBe("intel_mismatch");
  });
});
