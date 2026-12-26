import test from "node:test";
import assert from "node:assert/strict";
import { fixture, order, t } from "./fixtures.mjs";
import { Broker } from "./broker.mjs";
import { cycle } from "../../src/lib/engine.mjs";

test("failed review yields only an attributed Research fill with valid routes", async () => {
  const { intent, fill } = order("shadow");
  const { state, log } = await cycle(
    {},
    t,
    async () => ({ rows: [{ ...intent.episode, firstSeen: t, attempt: 1 }] }),
    () => ({
      quotes: async () => ({ shadow: { ...intent.check.primary, pair: intent.episode.pool } }),
      safety: async () => intent.check.risk,
      think: async () => null,
    }),
  );
  assert.equal(state.open.length, 0);
  assert.equal(log[0].facts.aiStatus, "unavailable");
  intent.decision = log[0];
  assert.throws(() => bypass({ ...log[0], kind: "Veto" }), /Invalid outage evidence/);
  function bypass(decision) {
    const other = new Broker();
    try {
      other.submit({ ...intent, decision });
    } finally {
      other.close();
    }
  }
  const b = new Broker(":memory:", { floor: 8000 });
  assert.deepEqual(b.submit(intent), { primary: "Model unavailable", research: "Reserved" });
  assert.equal(b.submit(fill).research, "Open");
  const [p, r] = b.snapshot().books;
  assert.equal(p.positions.length, 0);
  assert.equal(r.positions[0].aiStatus, "unavailable");
  b.close();
  const blocked = new Broker();
  intent.check.risk.rugged = true;
  assert.equal(blocked.submit(intent).research, "Ineligible");
  blocked.close();
});
import { rejectedOutcomes } from "./outcomes.mjs";
import { withJournal } from "./journal.mjs";
test("terminal rejection once, horizon quotes only, no invented outcomes", () => {
  const e = fixture();
  const at = t + 600000;
  const event = {
    mint: e.mint,
    at,
    kind: "Wait",
    retry: false,
    reason: "Model unavailable",
    facts: { price: 1, pair: e.pool, lockId: e.lockId },
  };
  const mark = (minutes, price) => ({
    ...e.marks[0],
    price,
    observed: at + 60000 * minutes,
    received: at + 60000 * minutes,
  });
  e.marks = [mark(14, 10), mark(15, 1.5), mark(60, 2), mark(360, 0.5)];
  const { copy } = withJournal({ episodes: [e] }, [
    { ran_at: new Date(at).toISOString(), decisions: [event, event] },
  ]);
  const r = rejectedOutcomes(copy);
  assert.equal(r.rows.length, 1);
  assert.deepEqual(r.rows[0].returns, { 15: 0.5, 60: 1, 360: -0.5, 1440: null, 2880: null, 4320: null, 10080: null });
  assert.equal(r.summary[0].plus50, 1);
  assert.equal(r.summary[1].double, 1);
  assert.equal(r.summary[2].minus50, 1);
  assert.equal(r.summary[0].insufficientSample, true);
  copy.episodes[0].marks = [mark(18, 3), { ...mark(15, 4), pool: "wrong" }];
  const missing = rejectedOutcomes(copy).summary[0];
  assert.equal(missing.n, 0);
  assert.equal(missing.missing, 1);
  assert.equal(missing.double, null);
  copy.episodes[0].recorded[0].retry = true;
  assert.equal(rejectedOutcomes(copy).rows.length, 0);
});
import { sniperReport, replay } from "./replay.mjs";
test("sniper sleeve retains hard checks, never contributes to primary, tracked or lessons", () => {
  const b = new Broker(":memory:", { sniperSleeve: true, floor: 6000, scoring: false });
  const x = order("special");
  x.intent.episode.source = "sniper_source";
  assert.deepEqual(b.submit(x.intent), {
    primary: "Ineligible",
    research: "Ineligible",
    sniper_source: "Reserved",
  });
  b.submit(x.fill);
  b.submit(x.tick(t + 120000, 0.7));
  b.submit(x.exit(t + 121000, 17000000));
  const state = b.snapshot();
  assert.equal(state.sniper.closed, 1);
  assert.ok(state.sniper.expectancyUSD < 0);
  assert.equal(state.learning.closedMints, 0);
  assert.ok(state.books.slice(0, 2).every((x) => x.net === 0 && x.closed.length === 0));
  const y = order("thin", t + 180000);
  y.intent.episode.source = "sniper_source";
  y.intent.check.primary.liq = 7000;
  assert.equal(b.submit(y.intent).sniper_source, "Ineligible");
  b.close();
  const e = fixture("special");
  e.source = "sniper_source";
  const input = { episodes: [e, fixture()] };
  assert.equal(replay(input).rows[0].B.status, "Review");
  assert.equal(replay(input).B.closed, 1);
  assert.equal(sniperReport(input).closed, 1);
  e.checks[0].risk.rugged = true;
  assert.equal(sniperReport(input).closed, 0);
});

test("sample guard counts distinct tracked mints and skips later entries", () => {
  const episodes = Array.from({ length: 21 }, (_, i) => {
    const e = fixture("x" + i);
    e.recorded = [{ kind: "Expired", reason: "Weak buy flow", at: t, price: 1, pair: e.pool }];
    e.marks = [{ ...e.marks[0], observed: t + 900000, received: t + 900000 }];
    return e;
  });
  episodes[20].source = "sniper_source";
  const summary = () =>
    rejectedOutcomes({ episodes }).summary.find(
      (r) => r.reason === "Weak buy flow" && r.minutes === 15,
    );
  assert.equal(summary().n, 20);
  assert.equal(summary().insufficientSample, false);
  episodes[0].recorded.push({ kind: "Open", at: t + 1000 });
  assert.equal(summary().insufficientSample, true);
});

test("delayed marks use the rejection clock, first receipt and bounded same-pool evidence", () => {
  const e = fixture();
  const at = t + 3600000;
  const minute = 60000;
  e.recorded = [{ at, kind: "Expired", reason: "Thin liquidity", price: 2, pair: e.pool }];
  const mark = (m, price, lag = 0) => ({
    mint: e.mint, pool: e.pool, observed: at + m * minute,
    received: at + (m + lag) * minute, price,
  });
  e.marks = [mark(1380, 100), mark(1450, 12), mark(1441, 4, 1),
    mark(2880, 1, 2), mark(4320 + 15, 3), mark(10080, 2)];
  const report = m => rejectedOutcomes({ episodes: [e], asOf: at + m * minute });
  const early = report(1441);
  assert.equal(early.rows[0].returns[1440], null);
  const bucket = early.summary.find(x => x.reason === "Thin liquidity" && x.minutes === 1440);
  assert.deepEqual([bucket.n, bucket.pending, bucket.missing, bucket.double], [0, 1, 0, null]);
  const final = report(10080);
  assert.equal(final.summary.length, 49);
  assert.deepEqual(final.rows[0].returns, {
    15: null, 60: null, 360: null, 1440: 1, 2880: -0.5, 4320: 0.5, 10080: 0,
  });
  assert.equal(final.rows[0].outcomes[1440].received, at + 1442 * minute);
  assert.deepEqual(report(10080), final);
  e.marks = [{ ...mark(1440, 6), pool: "other" }, mark(1440, 5, 3), mark(1456, 8)];
  assert.equal(report(1455).rows[0].outcomes[1440].status, "missing_quote");
  e.recorded[0].price = null;
  assert.equal(report(1455).rows[0].outcomes[1440].status, "missing_anchor");
});

test("future decisions cannot erase earlier outcomes and duplicate locks fail closed", () => {
  const e = fixture();
  e.recorded = [{ at: t, kind: "Skip", reason: "Weak buy flow", pair: e.pool, price: 1 },
    { at: t + 5000, loggedAt: t + 10000, kind: "Open" }];
  assert.equal(rejectedOutcomes({ episodes: [e], asOf: t + 6000 }).rows.length, 1);
  assert.equal(rejectedOutcomes({ episodes: [e], asOf: t + 10000 }).rows.length, 0);
  assert.throws(() => rejectedOutcomes({ episodes: [e, e] }), /Duplicate tracked lock/);
});
