import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Broker, ticket, equity, initialCash } from "./broker.mjs";
import { order, t } from "./fixtures.mjs";

const file = () => join(mkdtempSync(join(tmpdir(), "paper-")), "book.db");
const primary = (b) => b.snapshot().books[0];
function open(b, x) {
  assert.equal(b.submit(x.intent).primary, "Reserved");
  assert.equal(b.submit(x.fill).primary, "Open");
}
test("restart, duplicate submit across connections, gap through stop and eventual exit", () => {
  const path = file();
  let b = new Broker(path);
  const x = order("x");
  b.submit(x.intent);
  b.close();
  b = new Broker(path);
  const other = new Broker(path);
  open(b, x);
  other.submit(x.fill);
  assert.equal(primary(other).cash, initialCash - ticket);
  assert.equal(primary(b).positions.length, 1);
  assert.throws(() => other.submit({ ...x.fill, at: t + 3000 }), /Conflicting/);
  other.close();
  b.submit(x.tick(t + 120000, 0.7));
  assert.equal(primary(b).positions[0].exit, "Stop loss");
  assert.equal(b.submit({ ...x.exit(t + 121000, 15000000), sell: null }).primary, "Exit pending");
  assert.equal(equity(primary(b)), null);
  assert.equal(b.submit(order("y", t + 122000).intent).primary, "Entries paused");
  b.close();
  b = new Broker(path);
  const sell = x.exit(t + 240000, 12500000);
  b.submit(sell);
  b.submit(sell);
  assert.equal(primary(b).net, -12510000);
  assert.equal(primary(b).cash, initialCash - 12510000);
  assert.equal(primary(b).closed.length, 1);
  b.close();
});
test("missing, wrong-size, stale, changed-pool, high impact and failed rechecks release reservations", () => {
  for (const change of [
    (x) => (x.buy = null),
    (x) => (x.reverse.tokens = "23"),
    (x) => x.buy.usdc++,
    (x) => (x.buy.at = t),
    (x) => (x.buy.pool = "other"),
    (x) => (x.buy.impactBps = 201),
    (x) => (x.check.primary.liq = 1),
    (x) => (x.check.risk.rugged = true),
    (x) => (x.at += 11000),
    (x) => (x.buy.cost = -10),
    (x) => (x.reverse = null),
  ]) {
    const b = new Broker(),
      x = order("x");
    b.submit(x.intent);
    change(x.fill);
    assert.equal(b.submit(x.fill).primary, "Cancelled");
    assert.equal(primary(b).cash, initialCash);
    assert.equal(primary(b).reserved, 0);
    b.close();
  }
});
test("cooldown, timeout, capacity, duplicate mint and offline controls", () => {
  const b = new Broker();
  for (const id of ["a", "b", "c"]) b.submit(order(id).intent);
  assert.equal(b.submit(order("d").intent).primary, "Capacity");
  b.submit({ id: "tick", kind: "TICK", at: t + 30000 });
  assert.equal(primary(b).reserved, 0);
  const x = order("x", t + 31000);
  open(b, x);
  assert.equal(b.submit({ ...order("x", t + 35000).intent, id: "xx" }).primary, "Capacity");
  b.submit({ kind: "FLATTEN", id: "stop", at: t + 40000 });
  assert.equal(primary(b).positions[0].exit, "Emergency");
  assert.equal(
    b.submit({ kind: "RESUME", ack: true, id: "early", at: t + 41000 }).primary,
    "Resume blocked",
  );
  b.submit(x.exit(t + 42000, 26000000));
  b.submit({ kind: "RESUME", ack: true, id: "resume", at: t + 43000 });
  assert.equal(b.submit({ ...order("x", t + 44000).intent, id: "later" }).primary, "Cooldown");
  b.close();
});
test("daily loss stops primary, shadow continues, manual pause cancels shadow too", () => {
  const b = new Broker();
  for (let i = 0; i < 2; i++) {
    const at = t + 10000 * i,
      x = order("x" + i, at);
    open(b, x);
    b.submit(x.tick(at + 3000, 0.4));
    b.submit(x.exit(at + 4000, 10000000));
  }
  assert.deepEqual(b.submit(order("y", t + 20000).intent), {
    primary: "Entries paused",
    research: "Reserved",
  });
  assert.ok(b.snapshot().books.every((book) => book.breaches.length === 1));
  b.submit({ id: "pause", kind: "PAUSE", at: t + 22000 });
  assert.ok(b.snapshot().books.every((book) => book.paused && book.reserved === 0));
  assert.equal(
    b.submit({ id: "ack", kind: "RESUME", ack: true, at: t + 23000 }).primary,
    "Resume blocked",
  );
  assert.equal(
    b.submit({ id: "tomorrow", kind: "RESUME", ack: true, at: t + 86400000 }).primary,
    "Resumed",
  );
  b.close();
});
test("trailing stop, target, liquidity break, TTL and unpriced marks", () => {
  for (const [trigger, price, liq, delay] of [
    ["Trailing stop", 1.1, 20000, 10000],
    ["Target", 2, 20000, 10000],
    ["Liquidity break", 1, 7900, 10000],
    ["Time limit", 1.3, 20000, 21602000],
  ]) {
    const b = new Broker(),
      x = order("x");
    open(b, x);
    b.submit({ ...x.tick(t + 4000, 1), sell: null });
    assert.equal(equity(primary(b)), null);
    b.submit(x.tick(t + 6000, 1.5));
    const m = x.tick(t + delay, price);
    m.quote.liq = liq;
    b.submit(m);
    assert.equal(primary(b).positions[0].exit, trigger);
    b.close();
  }
});
test("invalid commands roll back, signing fields rejected and journal edits fail closed", () => {
  const path = file(),
    b = new Broker(path);
  assert.throws(() => b.submit({ kind: "REAL", id: "bad", at: t }));
  assert.throws(() => b.submit({ kind: "TICK", at: t, id: "k", transaction: "fake" }));
  b.submit(order("x").intent);
  const db = new DatabaseSync(path);
  db.exec("UPDATE paper SET outcome='{}'");
  db.close();
  assert.throws(() => b.snapshot(), /integrity/);
  b.close();
});
test("a held lock, stale market recheck and injected order fields cannot open a position", () => {
  const b = new Broker();
  const x = order("held");
  x.intent.episode.source = "sniper_source";
  assert.equal(b.submit(x.intent).primary, "Ineligible");
  const y = order("safe");
  b.submit(y.intent);
  y.fill.buy.payload = "unexpected";
  assert.equal(b.submit(y.fill).primary, "Cancelled");
  const z = order("stale", t + 3000);
  b.submit(z.intent);
  z.fill.at += 10001;
  z.fill.check.at = z.fill.at;
  z.fill.buy.at = z.fill.at;
  z.fill.reverse.at = z.fill.at;
  assert.equal(b.submit(z.fill).primary, "Cancelled");
  assert.equal(primary(b).cash, initialCash);
  b.close();
});
