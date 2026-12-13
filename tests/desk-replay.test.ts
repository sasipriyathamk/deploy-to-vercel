import { it, expect } from "vitest";
import { analyze, replay } from "../src/lib/desk/replay";
const minute = 60000;
const p = (t: number, mc: number, liq = 100, source = "rank") => ({
  at: t * minute,
  mc,
  liq,
  source,
});
it("replays CONCENTRIC without dating completed captures as prices", () => {
  const at = 1797112118436,
    path = [
      {
        at: 1797113267916,
        source: "watch",
        mc: 50931.51917519771,
        liq: 13426.60604394642,
      },
      {
        at: 1797114739823,
        source: "watch",
        mc: 24917.104240235574,
        liq: 9237.69831438924,
      },
      { at: 1797115365014, source: "rank", mc: 31334.1, liq: 10117.4 },
      { at: 1797115666294, source: "rank", mc: 97906.1, liq: 19927 },
      {
        at: 1797117712809,
        source: "watch",
        mc: 334096.4437642453,
        liq: 38212.68398150906,
      },
    ];
  const result = analyze(at, 50526, null, path, path[4].at)!;
  expect(result.breach?.mc).toBeCloseTo(24917.1, 1);
  expect(result.reclaim?.mc).toBeCloseTo(97906.1);
  expect(result.high.mc).toBeCloseTo(334096.44);
  expect(result.holes).toBe(1);
  expect(analyze(at, 50526, null, path, path[2].at)?.reclaim).toBeNull();
});
it("keeps the original breach and requires a fresh hold on re-entry", () => {
  const path = [p(1, 70), p(10, 101), p(21, 104), p(22, 74), p(24, 101)];
  const phase = (now: number) => analyze(0, 100, 100, path, now * minute)!;
  expect(phase(21).phase).toBe("Reclaimed");
  expect(phase(24).phase).toBe("Base range");
  expect(phase(24).breach?.at).toBe(minute);
  expect(phase(60).phase).toBe("Data stale");
});
it("requires comparable liquidity and never upgrades a price bounce alone", () => {
  const path = [p(1, 60, 80), p(31, 90, 95)];
  expect(analyze(0, 100, 100, path, 31 * minute)?.phase).toBe("Recovery watch");
  expect(analyze(0, 100, null, path, 31 * minute)?.phase).toBe("Base range");
  expect(
    analyze(0, 100, 100, [path[0], p(31, 90, 95, "watch")], 31 * minute)?.phase,
  ).toBe("Base range");
});
it("tests from decision MC, freezes phase and censors gaps", () => {
  const run = (...rest: ReturnType<typeof p>[]) =>
    replay(0, 100, 100, [p(120, 200), ...rest], 480 * minute);
  expect(run(p(130, 140), p(145, 400))).toMatchObject({
    phase: "Advancing",
    result: "−30%",
    double: "Yes",
  });
  expect(run(p(130, 300), p(190, 400))).toMatchObject({
    result: "+50%",
    double: "Sparse",
  });
  expect(run(p(151, 400)).result).toBe("Sparse");
  expect(
    run(...Array.from({ length: 12 }, (_, i) => p(150 + 30 * i, 200))),
  ).toMatchObject({ result: "Neither", double: "No" });
});
it("checks sustained exhaustion and separates cooling from an active breakout", () => {
  const phase = (...path: ReturnType<typeof p>[]) =>
    analyze(0, 100, 100, path, path.at(-1)!.at)?.phase;
  expect(phase(p(1, 200), p(30, 45, 55), p(60, 45, 55), p(90, 45, 55))).toBe(
    "Exhausted",
  );
  expect(phase(p(1, 200), p(30, 45, 55), p(90, 45, 55))).not.toBe("Exhausted");
  expect(phase(p(1, 160), p(31, 102, 85))).toBe("Cooling");
  const breakout = { ...p(31, 120), pace: 1.5, share: 0.55 };
  expect(phase(p(1, 100), breakout)).toBe("Breakout");
  expect(phase(p(1, 100), p(31, 120))).toBe("Advancing");
  expect(phase(p(1, 79))).toBe("Below floor");
  expect(phase(p(1, 130), p(31, 100))).toBe("Pullback");
});
