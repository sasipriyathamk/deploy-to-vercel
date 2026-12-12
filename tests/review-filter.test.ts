import { describe, expect, it } from "vitest";
import { reviewStats, type Outcome, type ReviewRow } from "@/lib/ui/data";
import {
  LOCK_MC_RANGES,
  inLockMcRange,
  lockMcKeyOf,
  lockMcOf,
  outcomeOfParam,
  reviewHref,
  reviewScopeLabel,
  reviewStatRows,
  reviewVisible,
  type LockMcKey,
  type ReviewFilterRow,
} from "@/lib/ui/review-filter";

function row(outcome: Outcome, conf: number | null, entry: number | null, extra: Partial<ReviewRow> = {}): ReviewRow {
  return {
    outcome,
    logOnly: false,
    relock: false,
    peakX: 1.2,
    nowX: 1.1,
    lock: conf == null ? null : { at: 0, conf, entry, peak: null, hit2x: outcome === "win" },
    ...extra,
  } as ReviewRow;
}

const BOUNDS = [1, 19_999.99, 20_000, 49_999.99, 50_000, 99_999, 100_000, 249_999.99, 250_000, 700_000];

describe("lock MC ranges", () => {
  it("splits known lock MC on the stated boundaries", () => {
    expect(lockMcKeyOf(1)).toBe("u20");
    expect(lockMcKeyOf(19_999.99)).toBe("u20");
    expect(lockMcKeyOf(20_000)).toBe("20-50");
    expect(lockMcKeyOf(49_999.99)).toBe("20-50");
    expect(lockMcKeyOf(50_000)).toBe("50-100");
    expect(lockMcKeyOf(99_999)).toBe("50-100");
    expect(lockMcKeyOf(100_000)).toBe("100-250");
    expect(lockMcKeyOf(249_999.99)).toBe("100-250");
    expect(lockMcKeyOf(250_000)).toBe("250plus");
    expect(lockMcKeyOf(700_000)).toBe("250plus");
    for (const mc of BOUNDS) {
      const key = lockMcKeyOf(mc);
      const hits = LOCK_MC_RANGES.filter((r) => r.key !== "all" && inLockMcRange(mc, r.key));
      expect(hits.map((r) => r.key)).toEqual([key]);
    }
  });

  it("keeps unknown lock MC on All only", () => {
    const unknown = [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -1];
    for (const entry of unknown) {
      expect(lockMcKeyOf(entry)).toBeNull();
      expect(inLockMcRange(entry, "all")).toBe(true);
      for (const band of LOCK_MC_RANGES) {
        if (band.key === "all") continue;
        expect(inLockMcRange(entry, band.key)).toBe(false);
      }
    }
  });

  it("ignores a bad mc query and keeps a real one", () => {
    expect(lockMcOf(undefined)).toBe("all");
    expect(lockMcOf("nope")).toBe("all");
    expect(lockMcOf("20-50")).toBe("20-50");
    expect(outcomeOfParam("win")).toBe("win");
    expect(outcomeOfParam("maybe")).toBe("all");
  });
});

describe("review filter combination", () => {
  const rows: ReviewRow[] = [
    row("win", 90, 25_000),
    row("win", 82, 25_000),
    row("loss", 90, 25_000),
    row("win", 90, 80_000),
    row("open", 90, null),
    row("open", 88, 0),
    row("loss", 91, 250_000),
    row("win", 70, 15_000),
    row("win", 90, 700_000, { logOnly: true, peakX: 3, nowX: 2.4 }),
  ];

  it("ANDs outcome, confidence, and lock MC", () => {
    const hit = reviewVisible(rows, { outcome: "win", conf: 85, mc: "20-50" });
    expect(hit).toEqual([rows[0]]);
    expect(reviewVisible(rows, { outcome: "all", conf: 85, mc: "20-50" })).toEqual([rows[0], rows[2]]);
    expect(reviewVisible(rows, { outcome: "loss", conf: 0, mc: "250plus" })).toEqual([rows[6]]);
    expect(reviewVisible(rows, { outcome: "open", conf: 85, mc: "all" }).every((r) => r.outcome === "open")).toBe(true);
  });

  it("counts unknown MC only in All, including when outcome and confidence are set", () => {
    const unknowns = reviewVisible(rows, { outcome: "open", conf: 85, mc: "all" }).filter((r) => r.lock?.entry == null || (r.lock?.entry ?? 0) <= 0);
    expect(unknowns).toEqual([rows[4], rows[5]]);
    for (const key of ["u20", "20-50", "50-100", "100-250", "250plus"] as LockMcKey[]) {
      expect(reviewVisible(rows, { outcome: "open", conf: 85, mc: key }).some((r) => (r.lock?.entry ?? 0) <= 0)).toBe(false);
    }
  });

  it("stats follow confidence and lock MC, not the outcome chip", () => {
    const scoped = reviewStatRows(rows, { conf: 85, mc: "20-50" });
    expect(scoped).toEqual([rows[0], rows[2]]);
    const stats = reviewStats(scoped);
    expect(stats.locks).toBe(2);
    expect(stats.win).toBe(1);
    expect(stats.loss).toBe(1);
    expect(stats.winRate).toBeCloseTo(0.5);
    const table = reviewVisible(rows, { outcome: "win", conf: 85, mc: "20-50" });
    expect(table).toHaveLength(1);
    expect(reviewStats(reviewStatRows(rows, { conf: 85, mc: "20-50" })).locks).toBe(2);
  });

  it("keeps a log-only row in the $250K+ table and out of the stat set", () => {
    const table = reviewVisible(rows, { outcome: "all", conf: 0, mc: "250plus" });
    expect(table.map((r) => r.lock?.entry)).toEqual([250_000, 700_000]);
    expect(reviewStats(reviewStatRows(rows, { conf: 0, mc: "250plus" })).locks).toBe(1);
  });

  it("keeps the other filters in the URL when one changes", () => {
    expect(reviewHref("all", 0, "all")).toBe("/review");
    expect(reviewHref("win", 85, "20-50")).toBe("/review?o=win&conf=85&mc=20-50");
    expect(reviewHref("open", 90, "u20")).toBe("/review?o=open&conf=90&mc=u20");
    expect(reviewHref("all", 90, "100-250")).toBe("/review?conf=90&mc=100-250");
    expect(reviewHref("loss", 0, "250plus")).toBe("/review?o=loss&mc=250plus");
    expect(reviewScopeLabel(0, "all")).toBe("all confidence");
    expect(reviewScopeLabel(85, "all")).toBe("lock conf 85+");
    expect(reviewScopeLabel(85, "20-50")).toBe("lock conf 85+ · $20K–$50K");
    expect(reviewScopeLabel(0, "250plus")).toBe("all confidence · $250K+");
  });

  it("chip counts for the selected range match the table", () => {
    const sel = { outcome: "win" as const, conf: 85 as const, mc: "50-100" as const };
    const table = reviewVisible(rows, sel);
    const mcCount = reviewVisible(rows, { ...sel, mc: "50-100" }).length;
    const outcomeCount = reviewVisible(rows, { ...sel, outcome: "win" }).length;
    expect(mcCount).toBe(table.length);
    expect(outcomeCount).toBe(table.length);
    const allMc = reviewVisible(rows, { outcome: "all", conf: 0, mc: "all" });
    const summed = (["u20", "20-50", "50-100", "100-250", "250plus"] as LockMcKey[])
      .reduce((n, key) => n + reviewVisible(rows, { outcome: "all", conf: 0, mc: key }).length, 0);
    const unknown = allMc.filter((r) => lockMcKeyOf(r.lock?.entry) == null).length;
    expect(summed + unknown).toBe(allMc.length);
    expect(unknown).toBe(2);
  });
});

describe("review filter types stay narrow", () => {
  it("accepts the row shape the page filters", () => {
    const sample: ReviewFilterRow = { outcome: "open", lock: { conf: 80, entry: 40_000 } };
    expect(reviewVisible([sample], { outcome: "open", conf: 80, mc: "20-50" })).toEqual([sample]);
  });
});
