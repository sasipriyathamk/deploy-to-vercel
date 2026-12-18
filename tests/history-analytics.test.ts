import { describe, it, expect } from "vitest";
import { buildHistoryReport, type LockInput, type Observation } from "../src/lib/history/analytics";

const lock = Date.parse("2026-12-08T01:00:00Z");
const hour = 60 * 60_000;
const iso = (t: number) => new Date(t).toISOString();
const sample = (hours: number, price: number | null, mc: number | null = null): Observation =>
  ({ at: lock + hours * hour, price, mc });
function input(overrides: Partial<LockInput> = {}): LockInput {
  return {
    mint: "mintA", symbol: "A", origin: "archive", lockedAt: iso(lock), nextLockAt: null,
    confidence: 88, entryMc: 100_000, entryPrice: 0.0001, entryLiquidity: 20_000,
    peakMc: 300_000, peakAt: iso(lock + 5 * hour), hit2xAt: null, milestoneKnown: true,
    reviewStatus: null, reviewAt: null, samples: [], ...overrides,
  };
}
function report(inputs: LockInput[], now = lock + 48 * hour) {
  return buildHistoryReport(inputs,
    { eventCount: inputs.length, archiveEventCount: inputs.length, currentEventCount: 0 },
    { clean: 2, risky: 1 }, now);
}

describe("historical cohort analytics", () => {
  it("keeps cohort eligibility separate from milestone field availability", () => {
    const seen = report([
      input({ hit2xAt: iso(lock + hour) }),
      input({ mint: "B", milestoneKnown: false }),
      input({ mint: "C", entryMc: 600_001 }),
      input({ mint: "D", entryMc: 600_000, confidence: 80 }),
      input({ mint: "E", entryMc: 10_999 }),
      input({ mint: "F", confidence: 79 }),
      input({ mint: "G", hit2xAt: iso(lock - hour) }),
    ]);
    expect(seen.uniqueMints).toBe(7);
    expect(seen.eligibleCount).toBe(4);
    expect(seen.recordedDoubles).toBe(1);
    expect(seen.milestoneKnownCount).toBe(2);
    expect(seen.milestoneUnknownCount).toBe(2);
    expect(seen.confidenceGroups.reduce((a, b) => a + b.count, 0)).toBe(4);
    expect(seen.confidenceGroups.reduce((a, b) => a + b.known, 0)).toBe(2);
  });

  it("uses a prior quote only and prefers price with an explicitly labelled MC fallback", () => {
    const seen = report([input({
      samples: [
        sample(0.95, 0.00015, 400_000),
        sample(1.01, 0.1, 9_999_999),
        sample(5.8, null, 180_000),
        sample(23.9, 0.0002, 400_000),
      ],
      hit2xAt: iso(lock + 2 * hour),
    })]);
    const [a, b, c] = seen.rows[0].checkpoints;
    expect(a.basis).toBe("price");
    expect(a.pct).toBeCloseTo(50);
    expect(a.at).toBe(iso(lock + 0.95 * hour));
    expect(a.milestoneHit).toBe(false);
    expect(b.basis).toBe("market cap");
    expect(b.pct).toBeCloseTo(80);
    expect(b.milestoneHit).toBe(true);
    expect(c.pct).toBeCloseTo(100);
    expect(seen.horizons[2].doubled).toBe(1);
    expect(seen.horizons[1].priceCount).toBe(0);
    expect(seen.horizons[1].marketCapCount).toBe(1);
  });

  it("reports stale and absent checkpoints as uncovered, censors a subsequent lock and pending horizon", () => {
    const seen = report([
      input({ nextLockAt: iso(lock + 4 * hour), samples: [sample(0.5, 0.0002), sample(5.9, 0.0003)] }),
      input({ mint: "B", samples: [sample(5.49, 0.0002)] }),
    ], lock + 8 * hour);
    expect(seen.horizons.map(h => h.eligible)).toEqual([2, 1, 0]);
    expect(seen.horizons.map(h => h.covered)).toEqual([0, 0, 0]);
    expect(seen.horizons[0].medianPct).toBeNull();
    expect(seen.rows.find(r => r.mint === "mintA")?.checkpoints[1].eligible).toBe(false);
  });

  it("never uses a milestone or peak after a later lock or before the original lock", () => {
    const seen = report([input({
      nextLockAt: iso(lock + 5 * hour),
      hit2xAt: iso(lock + 6 * hour),
      peakAt: iso(lock + 7 * hour),
    })]);
    expect(seen.rows[0]).toMatchObject({ recordedDouble: false, milestoneKnown: false, hit2xAt: null, peakPct: null });
  });

  it("counts all review records separately and distinguishes timing from outcome", () => {
    const seen = report([
      input({ reviewStatus: "clean", reviewAt: iso(lock - hour), hit2xAt: iso(lock + hour) }),
      input({ mint: "B", reviewStatus: "risky", reviewAt: iso(lock + hour), milestoneKnown: false }),
      input({ mint: "C", reviewStatus: "clean", reviewAt: iso(lock + hour), entryMc: 1000 }),
    ]);
    expect(seen.reviewedCount).toBe(3);
    expect(seen.deepnets.find(d => d.status === "clean")).toMatchObject({ reviews: 2, eligible: 1, prelock: 1, prelockKnown: 1, prelockDoubles: 1 });
    expect(seen.deepnets.find(d => d.status === "risky")).toMatchObject({ reviews: 1, eligible: 1, retrospective: 1, retrospectiveKnown: 0 });
  });

  it("requires a measured double, later 40% drawdown and still later sampled peak reclaim on one basis", () => {
    const seen = report([
      input({ samples: [
        sample(1, 0.0002), sample(2, 0.0003), sample(3, 0.00017), sample(4, 0.00031),
      ] }),
      input({ mint: "B", samples: [sample(1, 0.0003), sample(2, 0.00019), sample(3, 0.00031)] }),
      input({ mint: "C", samples: [sample(1, 0.0003), sample(2, null, 100_000), sample(3, 0.00031)] }),
      input({ mint: "D", nextLockAt: iso(lock + 3 * hour), samples: [sample(1, 0.0003), sample(2, 0.00013), sample(3, 0.0004)] }),
      input({ mint: "E", samples: [sample(1, 0.0001), sample(2, 0.00004), sample(3, 0.00019)] }),
    ]);
    expect(seen.secondWave.eligible).toBe(4);
    expect(seen.secondWave.observed).toBe(1);
    const example = seen.secondWave.examples[0];
    expect(example.mint).toBe("mintA");
    expect(example.basis).toBe("price");
    expect(example.peakPct).toBeCloseTo(200);
    expect(example.drawdownPct).toBeCloseTo(-43.33333);
    expect(example.recoveryPct).toBeCloseTo(82.35294);
  });
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { readHistory } from "@/lib/history/read";

it("reads real archive rows, isolates origins, deduplicates overlapping locks, and keeps notes private", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    await applyMigrations(db);
    await client.exec(`
      INSERT INTO tokens(mint,symbol,status) VALUES ('historic','HIST','archived'),('old','OLD','archived');
      INSERT INTO keel_archive.evidence(origin,kind,mint,body) VALUES
      ('a','conf80_locks','historic','{"locked_at":"2026-12-08T01:00Z","entry_mcap_usd":100000,"entry_price_usd":1,"entry_confidence":88,"hit_2x_at":"2026-12-08T02:00Z"}'),
      ('b','conf80_locks','historic','{"locked_at":"2026-12-08T01:00Z","entry_mcap_usd":100000,"entry_price_usd":1,"entry_confidence":88}'),
      ('nov','conf80_locks','old','{"locked_at":"2026-12-08T01:00Z","entry_mcap_usd":100000,"entry_price_usd":1,"entry_confidence":88}');
      INSERT INTO conf80_locks(mint,symbol,locked_at,entry_confidence,entry_mcap_usd)
      VALUES ('historic','HIST','2026-12-08T05:00Z',93,120000);
      INSERT INTO token_score_history(mint,observed_at,source,price_usd,mcap_usd,metrics)
      VALUES ('historic','2026-12-08T01:55Z','a',2,200000,'{"archive_origin":"a"}'),
      ('historic','2026-12-08T02:00Z','b',99,9900000,'{"archive_origin":"b"}'),
      ('historic','2026-12-08T02:00Z','live',77,7700000,'{}'),
      ('historic','2026-12-08T06:55Z','a',11,1100000,'{"archive_origin":"a"}');
      INSERT INTO keel_deepnets_reviews(mint,status,note,created_at,updated_at)
      VALUES ('historic','clean','PRIVATE NOTE','2026-12-08T00:00Z','2026-12-08T00:00Z'),
      ('unmatched','risky','PRIVATE NOTE','2026-12-08T00:00Z','2026-12-08T00:00Z');
    `);
    const result = await readHistory(db, lock + 48 * hour);
    expect(result).toMatchObject({ eventCount: 3, archiveEventCount: 2, currentEventCount: 1,
      uniqueMints: 2, eligibleCount: 2, milestoneKnownCount: 1, recordedDoubles: 1, reviewedCount: 2 });
    const historic = result.rows.find(r => r.mint === "historic")!;
    expect(historic.origin).toBe("a");
    expect(historic.checkpoints[0]).toMatchObject({ pct: 100, at: "2026-12-08T01:55:00.000Z", basis: "price" });
    expect(historic.checkpoints[1]).toMatchObject({ eligible: false, pct: null });
    expect(historic.reviewTiming).toBe("At/before lock");
    expect(JSON.stringify(result)).not.toContain("PRIVATE NOTE");
  } finally {
    await client.close();
  }
}, 30_000);
