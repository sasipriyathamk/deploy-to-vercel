import test from "node:test";
import assert from "node:assert/strict";
import { replay } from "./replay.mjs";
import { readFileSync } from "node:fs";

import { fixture, t } from "./fixtures.mjs";
const row = (e) => replay({ episodes: [e] }).rows[0];
test("historical cohort preserves unavailable episodes and source holds", () => {
  const d = replay(JSON.parse(readFileSync(new URL("./phase0.json", import.meta.url))));
  assert.equal(d.rows.length, 16);
  assert.equal(d.rows.filter((r) => r.B.status === "Review").length, 1);
  assert.equal(d.A.missing, 16);
  assert.equal(d.B.expectancyUSD, null);
});
test("no hindsight, stale, mismatched or mixed-pool fallback", () => {
  const e = fixture(),
    c = e.checks[0];
  c.backup = { ...c.primary };
  c.primary.buys = null;
  assert.equal(row(e).A0.status, "Incomplete quote");
  assert.equal(row(e).B.status, "Closed");
  for (const bad of [
    { pool: "other" },
    { mint: "wrong" },
    { received: t + 1 },
    { observed: t - 121000 },
  ]) {
    assert.equal(
      row({ ...e, checks: [{ ...c, backup: { ...c.backup, ...bad } }] }).B.status,
      "Incomplete quote",
    );
  }
  c.risk.received = t + 1;
  assert.equal(row(e).B.status, "No contemporaneous safety");
});
test("rerank ex-pool and require evidence", () => {
  const e = fixture(),
    risk = e.checks[0].risk;
  risk.topHolders[0].pct = 35;
  assert.equal(row(e).A0.status, "Ownership risk or unknown");
  assert.equal(row(e).B.status, "Closed");
  risk.topHolders.pop();
  assert.equal(row(e).B.status, "Insufficient ownership evidence");
});
test("stop fills on later mark, censor absent exits, keep original evidence separate", () => {
  const e = fixture();
  e.recorded = [{ at: t, kind: "Veto" }];
  const d = row(e);
  assert.equal(d.A[0].kind, "Veto");
  assert.ok(d.B.net < -12.5);
  assert.equal(d.B.exited, t + 241000);
  e.marks.pop();
  assert.equal(row(e).B.status, "Exit pending");
  assert.equal(row(e).B.net, undefined);
});
test("shared capacity clock, excluded outcomes, slippage, duplicate and empty checks", () => {
  const episodes = ["d", "b", "a", "c"].map(fixture);
  const d = replay({ episodes });
  assert.equal(d.B.closed, 3);
  assert.equal(d.B.rejected.closed, 1);
  assert.ok(replay({ episodes }, { slipBps: 100 }).B.netUSD < d.B.netUSD);
  assert.throws(() => replay({ episodes: [episodes[0], episodes[0]] }));
  assert.equal(replay({ episodes: [] }).A0.netUSD, null);
});
import { withJournal } from "./journal.mjs";
test("actual ledger joins on lock and digest, orphan exits remain separate", () => {
  const e = fixture(),
    input = { episodes: [e] };
  const events = [
    { mint: e.mint, at: t, kind: "Open", facts: { lockId: e.lockId }, digest: "D" },
    { mint: e.mint, at: t + 1, kind: "Exit", entry: "D", pnl: -4 },
    { mint: e.mint, at: t + 1, kind: "Exit", entry: "other", pnl: 50 },
  ];
  const { copy, unmatched } = withJournal(input, [
    { decisions: events },
    { decisions: events.slice(0, 2) },
  ]);
  assert.equal(replay(copy).A.recordedNetUSD, -4);
  assert.equal(unmatched.length, 1);
});
test("no time travel, interpolated stops, synthetic exits or excluded holder evidence", () => {
  const e = fixture();
  const fast = { ...e.marks[0], price: 0.1, received: t + 5000, observed: t + 5000 };
  e.marks.splice(1, 0, fast);
  assert.equal(row(e).B.triggeredAt, t + 121000);
  const later = structuredClone(e);
  later.checks[0].risk.verifiedPools = [];
  assert.equal(row(later).B.status, "Insufficient ownership evidence");
  e.checks[0].at = t - 1;
  assert.equal(row(e).A0.status, "Missing assessment");
});
