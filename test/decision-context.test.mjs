import test from "node:test";
import assert from "node:assert/strict";
import { providers } from "../src/lib/providers.mjs";
import { contexts } from "../src/lib/research/decision-context.mjs";
import { contextSql } from "../src/lib/research/signal-sources.mjs";
import { recall } from "../src/lib/research/episode-recall.mjs";
import { compact } from "../src/lib/research/context-summary.mjs";
const event={mint:"x",at:10000,facts:{mint:"x",source:"tracked",lockId:"1",price:2}};
const stamp=n=>new Date(n).toISOString();
const row={mint:"x",id:"1",locked_at:stamp(1),ms:"10000",baseline:1,
 completed_at:stamp(9999),signals:{holder_count:["rugcheck","landed",123],bot_degen_pct:["gmgn","landed",0]},
 status:"partial",history:[[stamp(100),10],[stamp(500),7],[stamp(900),10]]};
test("one shadow batch logs without fetching or returning a model verdict",async t=>{
 const fetch=t.mock.method(globalThis,"fetch",()=>assert.fail());
 const info=t.mock.method(console,"info",()=>{});
 let calls=0;
 const api=providers(()=>{},null,async(sql,[keys])=>{
   calls++;
   assert.equal(JSON.parse(keys).length,1);
   return [row];
 });
 assert.equal(await api.think(null,{shadowBatch:[event,{...event,facts:{...event.facts,source:"sniper_source"}}]}),null);
 assert.equal(calls,1);
 assert.equal(fetch.mock.callCount(),0);
 const log=JSON.parse(info.mock.calls[0].arguments[1]).row;
 assert.equal(log.capture.fields.holder_count.value,null);
 assert.equal(log.capture.fields.bot_degen_pct.value,0);
 assert.equal(log.samePool.waves,1);
 assert.equal(log.pricePct,100);
 assert.equal(log.recall.label,"Insufficient sample");
 for(const n of [200,350,500])assert.ok(Buffer.byteLength(JSON.stringify(compact(log,n)))<=n);
});
test("future evidence withheld at check time",async()=>{
 const future=stamp(10001);
 const [out]=await contexts([event],async()=>[{...row,completed_at:future,ai:[future,"late"],
   discussion:[1,1,future],history:[[future,99]],ranks:[[future,123]]}]);
 for(const k of ["capture","ai","fomo","samePool","rankProxy"])assert.equal(out[k]??null,null);
 assert.equal(out.research,null);
 assert.match(contextSql,/observed_at between c.locked_at and c.cutoff/);
 assert.match(contextSql,/received_at<=c.cutoff/);
 assert.doesNotMatch(contextSql,/token_lifecycle|peak_|hit_2x|gain_pct/);
});
test("prior settled verified mint threshold",()=>{
 assert.equal(recall([19,1,stamp(5)],10).meanUsd,null);
 assert.equal(recall([20,1,stamp(5)],10).meanUsd,1);
 assert.equal(recall([20,1,stamp(10)],10).meanUsd,null);
});
