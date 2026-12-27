import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, stats, recoveryReturn, replaySql, sampledExit, snapshotInfo, sampleLabel } from '../src/lib/research/opportunities.mjs';

const date = ms=>new Date(ms).toISOString();
function fixture(){
 const mark={status:'observed',price:4,return:1,target:901000,deadline:1021000,observed:902000,received:902000};
 return {locked_at:date(0),status:'Open',trail:[[400,'Wait'],[1500,'Open'],[3000,'Exit']],
 memory:[[date(100),'Weak buy flow',1,'p'],[date(300),'Market checks passed',1,'p']],
 books:{A:{status:'Rejected',rejected:date(1000),pool:'p',anchor:2,marks:{15:mark}}}};
}
const run=r=>replay(r,'A',15,1100000);
test('later Primary entry and exit survive missing Research quote',()=>{
 const row=fixture();
 row.books.A.marks[15]={status:'missing_quote'};
 const a=run(row);
 assert.equal(a.state,'missing_quote');
 assert.equal(a.result,null);
 assert.equal(a.primary,'Closed');
 assert.equal(a.checks.length,2);
 assert.equal(a.next[0],400);
});
test('valid observed and recovery returns use separate anchors',()=>{
 const row=fixture();
 assert.equal(run(row).result,1);
 assert.equal(recoveryReturn(run(row)),3);
 row.books.A.pool='other';
 assert.equal(recoveryReturn(run(row)),null);
});
test('ignore late, future, inconsistent or missing evidence',()=>{
 for(const patch of [{received:1021001},{return:0},{target:900000},{observed:5}]){
  const row=fixture();
  Object.assign(row.books.A.marks[15],patch);
  assert.equal(run(row).result,null);
 }
 assert.equal(replay(fixture(),'A',15,1000).result,null);
 assert.equal(replay(fixture(),'C',15,1100000).result,null);
});
test('count actual checks beyond four and keep Primary wait independent',()=>{
 const row=fixture();
 row.trail=Array.from({length:8},(_,i)=>[i+1,'Wait']);
 row.status='Wait';
 assert.equal(run(row).checks.length,8);
 assert.equal(run(row).primary,'Wait');
 row.status='Open';
 assert.equal(run(row).primary,'Unresolved');
});
test('exclude exactly one positive winner, preserve zero and unavailable',()=>{
 assert.deepEqual(stats([null,0,-1,4]),{n:3,mean:1,trimmed:-.5});
 assert.equal(stats([-2,-4]).trimmed,-3);
 assert.equal(stats([1]).trimmed,null);
});
test('lock-time only labels and bounded versioned read',()=>{
 assert.match(replaySql,/completed_at<=c.locked_at/);
 assert.match(replaySql,/using\(mint,lock_id,portfolio,policy_version\)/);
 assert.match(replaySql,/limit 100/);
 assert.doesNotMatch(replaySql,/peak_|gain_pct|cur_|update |delete |insert /i);
});
test('sampled exit never bridges missing horizons',()=>{
 const row=fixture();
 assert.match(sampledExit(row,'A',1100000),/target/);
 row.books.A.marks[15]={status:'missing_quote'};
 assert.equal(sampledExit(row,'A',1100000),'Unresolved');
});

test('headline sample badge uses the observed count',()=>{
  for (const n of [0,5,19]) assert.equal(sampleLabel(n), "n = "+n+" · Exploratory");
  assert.equal(sampleLabel(20),"n = 20");
});
test('snapshot provenance and strict two-hour boundary',()=>{
  const snapshot = seconds => snapshotInfo([date(0),0,0,null,"f360","partial",seconds]);
  assert.equal(snapshotInfo(null),null);
  assert.equal(snapshot(-1),null);
  assert.equal(snapshot(7200).stale,false);
  assert.equal(snapshot(7200.001).stale,true);
  assert.deepEqual(snapshot(388800),{kind:"f360",status:"partial",age:"4.5d",stale:true});
});
test('pending exit sample differs from overdue and absent episodes',()=>{
  const row=fixture();
  row.books.A.marks={};
  assert.equal(sampledExit(row,"A",1000),"Pending");
  assert.equal(sampledExit(row,"A",1100000),"Unresolved");
  assert.equal(sampledExit(row,"C",1000),"No episode");
});
