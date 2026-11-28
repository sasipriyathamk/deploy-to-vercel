import { describe, expect, it } from "vitest";
import { buildLockDecision } from "@/lib/capture/decision";

describe("lock decision record", () => {
  it("lists each lock check with value, rule and result", () => {
    const d = buildLockDecision({ at: "2026-11-28T05:47:00Z", confidence: 86, mcap_usd: 1_200_000, chg_h1: 12, vol_h1: 300_000, rug_score: 1, rug_insiders: 0, top10_pct: 22.5, pair_created_at: "2026-11-27T05:00:00Z" }, "2026-11-28T05:47:00Z");
    expect(d.checks.map((c) => c.key)).toEqual(["confidence", "mcap_cap", "launch_blowoff", "late_red_top", "severe_rug", "insiders", "top10"]);
    expect(d.checks.every((c) => c.pass)).toBe(true);
    expect(d.summary).toContain("Confidence 86 > 80");
    expect(d.summary).toContain("5/5 vetoes clear");
  });
  it("marks missing values as fail-open and a failing veto as blocked", () => {
    const d = buildLockDecision({ confidence: 81, top10_pct: 55 }, null);
    expect(d.checks.find((c) => c.key === "top10")!.pass).toBe(false);
    expect(d.checks.find((c) => c.key === "severe_rug")!.note).toMatch(/fail open/);
  });
});
