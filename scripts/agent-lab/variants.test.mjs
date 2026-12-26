import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, order, t } from "./fixtures.mjs";
import { Broker } from "./broker.mjs";
import { compare, replay } from "./replay.mjs";
test("revival and thin pool only in research", () => {
  const b = new Broker(":memory:", { floor: 6000, revival: true });
  const { intent, fill } = order("pool");
  for (const c of [intent, fill])
    Object.assign(c.check.primary, { age: 1600, liq: 7000, mc: 40000 });
  assert.deepEqual(b.submit(intent), {
    primary: "Ineligible",
    research: "Reserved",
  });
  assert.equal(b.submit(fill).research, "Open");
  b.close();
  const e = fixture();
  Object.assign(e.checks[0].primary, intent.check.primary, { mint: e.mint });
  const results = compare({ episodes: [e] });
  assert.equal(results.length, 12);
  for (const r of results)
    assert.equal(r.smallPumpSwap.closed, Number(r.floor === 6000 && r.revival));
});
test("late recovery after two misses", () => {
  const e = fixture();
  e.checks = [0, 1, 2].map((i) => {
    let c = structuredClone(e.checks[0]);
    c.at += 600000 * i;
    for (const x of [c.primary, c.risk]) x.observed = x.received = c.at;
    if (i < 2) c.primary.buys = 1;
    return c;
  });
  for (const tries of [2, 4])
    assert.equal(
      replay({ episodes: [e] }, { experiment: { tries } }).rows[0].B.checks
        .length,
      tries === 2 ? 2 : 3,
    );
});

test("Research retry budget survives journal replay and keeps Primary independent", () => {
  for (const tries of [2, 4]) {
    const b = new Broker(":memory:", { tries });
    const lock = order("retry").intent.episode;
    for (let i = 0; i < 4; i++) {
      const { intent } = order("retry", t + i * 600000);
      intent.id = "retry-" + i;
      intent.episode = lock;
      if (i < 3) intent.check.primary.buys = 1;
      const r = b.submit(intent);
      assert.equal(
        r.research,
        i >= tries - 1 && tries === 2
          ? "Flow expired"
          : i === 3
            ? "Reserved"
            : "Retry flow",
      );
      assert.equal(r.primary, i === 3 ? "Reserved" : "Ineligible");
      b.snapshot();
    }
    b.close();
  }
});
