import test from "node:test";
import assert from "node:assert/strict";
import { runnerCounts, runnerStatus, alignedLastMc, reconcilePortfolio } from "../src/lib/research/runner-view.mjs";
import { portfolioTruth } from "../src/lib/research/portfolio-truth.mjs";

const now = Date.parse("2026-12-27T16:30:00Z");
const ago = m => new Date(now - m * 60000).toISOString();

test("runner status splits open, closed, pending and missing on the 10 minute fill window", () => {
  assert.equal(runnerStatus({ entry: 1, closed: ago(5) }, now), "closed");
  assert.equal(runnerStatus({ entry: 1 }, now), "open");
  assert.equal(runnerStatus({ signal_at: ago(3) }, now), "pending");
  assert.equal(runnerStatus({ signal_at: ago(11) }, now), "missing");
});

test("runner counts add up to the rendered rows", () => {
  const rows = [
    { mint: "a", signals: 12, entry: 1, signal_at: ago(40) },
    { mint: "b", signals: 12, entry: 1, closed: ago(20), signal_at: ago(50) },
    { mint: "c", signals: 12, signal_at: ago(4) },
    ...Array.from({ length: 9 }, (_, i) => ({ mint: "m" + i, signals: 12, signal_at: ago(30 + i) })),
  ];
  const c = runnerCounts(rows, now);
  assert.equal(c.listed, 12);
  assert.equal(c.open, 1);
  assert.equal(c.closed, 1);
  assert.equal(c.pending, 1);
  assert.equal(c.missing, 9);
  assert.equal(c.open + c.closed + c.pending + c.missing, c.listed);
  assert.equal(c.filled, 2);
  assert.equal(c.capped, false);
});

test("runner counts flag a capped list and drop the smoke mint", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ mint: "m" + i, signals: 57, entry: 1, signal_at: ago(60) }));
  rows.push({ mint: "9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC", signals: 57, entry: 1, signal_at: ago(60) });
  const c = runnerCounts(rows, now);
  assert.equal(c.listed, 40);
  assert.equal(c.signals, 57);
  assert.equal(c.capped, true);
  assert.equal(runnerCounts([], now).listed, 0);
});

test("last MC stays on the entry supply basis so MC move equals price move", () => {
  // JELLYT: rank entry, diamond mark; diamond supply is ~4% higher.
  const entry = 0.000129636, entryMc = 124446, latest = 0.0001466, sampledMc = 146517;
  const last = alignedLastMc(entryMc, entry, latest, sampledMc);
  assert.ok(Math.abs(last / entryMc - latest / entry) < 1e-12);
  assert.ok(Math.abs(sampledMc / entryMc - latest / entry) > 0.03);
  assert.equal(alignedLastMc(null, entry, latest, sampledMc), sampledMc);
  assert.equal(alignedLastMc(null, entry, null, null), null);
});

test("portfolio marked total equals realized plus the sum of open position P&L", () => {
  const state = { at: now, net: -45.3, open: [{ pnl: -7.28, checked: now }, { pnl: 2.98, checked: now }], postTrack: [] };
  const p = portfolioTruth(state, now + 1000);
  const r = reconcilePortfolio(state.net, state.open.map(x => x.pnl));
  assert.equal(p.open, state.open.length);
  assert.ok(Math.abs(p.unrealized - r.unrealized) < 1e-12);
  assert.ok(Math.abs(p.marked - r.marked) < 1e-12);
  assert.ok(Math.abs(p.marked - (p.realized + p.unrealized)) < 1e-12);
  assert.equal(p.committed, 50);
});

import { signalTrail } from "../src/lib/research/runner-view.mjs";
test("Diamond signal, follow-up, entry and post-close mark retain independent sources",()=>{
  const t=Date.now(), at=i=>new Date(t+i*60000).toISOString();
  const row={signal_at:at(0),evidence:{source:"diamond",fillQuoteAttemptedAt:at(1)}};
  assert.equal(signalTrail(row,t).at(-1).label,"Fill deadline");
  assert.equal(signalTrail(row,t+600000).at(-1).label,"No fill recorded by deadline");
  const events=signalTrail({...row,entry:1,filled:at(2),fill_source:"rank",closed:at(4),marked:at(5),mark_source:"diamond"},t+600000);
  assert.deepEqual(events.map(e=>e.label),["Signal","Follow-up requested","Paper entry","2× close","Latest observation"]);
  assert.equal(events[2].source,"rank");
});

import { comparison } from "../src/lib/research/runner-view.mjs";
test("portfolio comparison separates signal age, stale marks, and missing fills",()=>{
  const now=Date.now(), time=new Date(now).toISOString();
  const row={source:"tracked",entry:2,peak:4,latest:3,marked:time,signal_at:time,id:String((now-4500000)*1000)};
  const result=comparison({open:[{price:1,last:2,checked:now,peak:2}],closed:[{peak:1}]},
    [row,{...row,id:String((now-4500001)*1000),stale:true,peak:2},{...row,entry:null},{...row,source:"sniper_source",closed:time}],now);
  assert.deepEqual(result.map(x=>[x.open,x.closed,x.hits,x.stale,x.mark]),[[1,1,1,0,2],[2,0,1,1,1.5],[1,0,1,0,1.5],[1,0,0,1,null],[0,1,1,0,null]]);
  assert.equal(result[1].peak,1.5);
  assert.equal(signalTrail({...row,filled:time},now).filter(e=>e.label==="Latest observation").length,0);
});
