import test from "node:test";
import assert from "node:assert/strict";
import {portfolioTruth} from "../src/lib/research/portfolio-truth.mjs";

test("mark open losses without double counting committed capital or target tracking",()=>{
 const p=portfolioTruth({at:100,net:10,open:[{pnl:-14,checked:100},{pnl:1,checked:100}],postTrack:[{}]},101);
 assert.deepEqual(p,{realized:10,unrealized:-13,marked:-3,committed:50,missing:0,open:2,following:1});
});
test("missing or stale marks never generate a profitable partial total",()=>{
 for(const pos of [{pnl:5,checked:1},{checked:400000},{pnl:1,stale:true,checked:400000}]){
  const p=portfolioTruth({at:400000,net:10,open:[pos]},400001);
  assert.equal(p.committed,25);
  assert.equal(p.marked,null);
  assert.equal(p.unrealized,null);
 }
});
test("flat book uses ledger net and no assumed bankroll",()=>{
 assert.equal(portfolioTruth({at:1,net:-5,open:[]},10).marked,-5);
 assert.equal(portfolioTruth({},10).marked,null);
});
