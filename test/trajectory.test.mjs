import test from "node:test";
import assert from "node:assert/strict";
import { extension, observe, retryLabel, trajectorySql } from "../src/lib/research/trajectory.mjs";

test("extension uses lock price, never market cap or missing values", () => {
  assert.equal(extension(3,2),50);
  assert.equal(extension(1,2),-50);
  assert.equal(extension(null,2),null);
  assert.equal(extension(1,0),null);
});
test("observer preserves independent baselines and pending state", () => {
  const row = [1,58,28,66,59,9,"Market checks passed","Weak buy flow"];
  const result = observe(row);
  assert.equal(result.cleared,"Weak buy flow");
  assert.deepEqual([result.gain,result.depth,result.volume,result.flow,result.delta],[58,28,66,59,9]);
  row[5]=null;
  assert.equal(observe(row).cleared,null);
  row[5]=0;
  row[6]="Thin liquidity";
  assert.equal(observe(row).cleared,null);
});
test("only scheduled waits count down", () => {
  const row = {status:"Wait",next_check:new Date(70000).toISOString()};
  assert.equal(retryLabel(row,0),"Next eligible in 1m 10s");
  assert.equal(retryLabel(row,70000),"Due for recheck");
  assert.equal(retryLabel({...row,status:"Expired"},0),"");
  assert.equal(retryLabel({...row,next_check:null},0),"");
});
test("read only bounded query matches both keys on shared timestamps", () => {
  assert.match(trajectorySql,/h.mint=c.mint and h.lock_id=c.lock_id/);
  assert.match(trajectorySql,/limit 32/);
  assert.doesNotMatch(trajectorySql,/update |insert |delete |peak_|cur_|gain_pct/i);
});
