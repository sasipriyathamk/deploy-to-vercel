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
 completed_at:stamp(9999),signals:{holder_count:["rugcheck","landed",123,stamp(9999)],bot_degen_pct:["gmgn","landed",0,stamp(9999)]},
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

test("first completion cannot authorize late, absent or different-snapshot sources",async t=>{
 const {PGlite}=await import("@electric-sql/pglite");
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`
 create table capture_snapshots(id bigint,mint text,completed_at timestamptz,kind text,status text,fields jsonb);
 create table capture_sources(snapshot_id bigint,source text,fetched_at timestamptz);
 insert into capture_snapshots values(5,'x',to_timestamp(9),'lock','partial',
 '{"website":{"s":"dex","st":"landed","v":"site"},"bundler_pct":{"s":"gmgn","st":"landed","v":23},
 "holder_count":{"s":"other","st":"landed","v":81},"top10_pct":{"s":"ok","st":"landed","v":12}}');
 insert into capture_sources values(5,'dex',to_timestamp(96)),(4,'dex',to_timestamp(8)),
 (5,'gmgn',to_timestamp(1463)),(5,'ok',to_timestamp(10));`);
 const join=contextSql.slice(contextSql.indexOf("from checks c"),contextSql.indexOf(") s on true")+11);
 const {rows:[result]}=await db.query(`with checks as (select 'x' mint,to_timestamp(1) locked_at,
 to_timestamp(10) cutoff) select s.* ${join}`);
 for(const key of ["website","bundler_pct","holder_count"])assert.equal(result.signals[key][2],null);
 assert.equal(result.signals.top10_pct[2],12);
 result.signals.website=["dex","landed",true,stamp(10001)];
 const [out]=await contexts([event],async()=>[{...row,...result}]);
 assert.equal(out.capture.fields.website.value,null);
 assert.equal(out.capture.fields.top10_pct.value,12);
});

for(const mode of ["timeout","budget","success"])test("shadow isolation: "+mode,async t=>{
 const {scheduleResearch}=await import("../src/lib/research/scheduler.mjs");
 t.mock.method(console,"warn",()=>{});
 let shared,child,finish;
 await scheduleResearch({id:"cycle",mode:"Discovery",log:[event]},{
   enabled:true,memory:true,defer:fn=>fn(),sample:async()=>{},
   worker:async(_,ctx)=>{
     shared=ctx.signal;
     if(mode==="budget")ctx.metrics.bytes=950000;
   },
   connect:signal=>async(sql,args)=>{
     if(sql.includes("with claimed"))return [{budget_paused:false}];
     if(sql.includes("with released")){finish=args;return [];}
     child=signal;
     return mode==="timeout"?new Promise(()=>{}):[];
   }
 });
 assert.equal(shared.aborted,false);
 assert.equal(child?.aborted,mode==="budget"?undefined:mode==="timeout");
 assert.equal(finish[2],null);
 assert.equal(finish[11],false);
 assert.ok(finish[5]<=1000000);
});
