import {expect,it} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {marketReceipt} from "@/lib/logic/market-receipt.mjs";
import {evaluateEntry,type Input} from "@/lib/signals/entry";
import {sql} from "drizzle-orm";
import {captureEntryObservations} from "@/lib/signals/observation";
import {scanEntries,candidates,inbox,entryForMint} from "@/lib/signals/store";
const mint="So11111111111111111111111111111111111111112";
const pool="So11111111111111111111111111111111111111113";
const sample=(now:number)=>{
 const at=now-2000;
 const receipt=(time:number,mc:number)=>marketReceipt({mint,baseMint:mint,source:"dexscreener",pool,observedAt:time,receivedAt:time,
   capOrigin:"dexscreener.marketCap",price:mc/1e9,mc,liq:22000,volH1:30000,changeH1:14})!;
 const checks=[{at,receipt:receipt(at,55000),buys:60,sells:30,volume:5000},
   {at:at-90000,receipt:receipt(at-90000,50000),buys:40,sells:30,volume:4000}];
 const row:Input={mint,symbol:"TEST",receipt:checks[0].receipt,checks,conf:88,cap:55000,liq:22000,price:55000/1e9,at,
   pending:false,blocked:false,lockConf:85,lockAt:at-180000,lockCap:42000,wallets:0,top:20,insiders:2,share:4,
   holders:240,rug:1,rugAt:at,rugged:false,revoked:true,born:at-7200000,flow:80,flowAt:at};
 return row;
};
it("gates separately from score on both qualification routes",()=>{
 const now=Date.now(),x=sample(now),run=(p:Partial<Input>)=>evaluateEntry({...x,...p},now);
 expect(run({}).ready).toBe(true);
 expect(run({lockConf:84}).ready).toBe(false);
 expect(run({wallets:2,conf:80,lockConf:null}).ready).toBe(true);
 expect(run({wallets:2,conf:79}).ready).toBe(false);
 for(const diff of [{blocked:true},{pending:true},{revoked:false},{top:52},{rug:75},{share:31},{rugAt:0},{liq:8499},{mint:"wrong"},{cap:0},{lockAt:now+100}]){
   expect(run(diff).ready).toBe(false);
 }
 expect(evaluateEntry(x,now+300001).score).toBeNull();
 expect(run({flowAt:now+1}).parts[5]).toBe(0);
});
it("rejects bad flow, missing confirmation and contradictory observations",()=>{
 const now=Date.now(),x=sample(now),[a,b]=x.checks;
 for(const checks of [[a],[a,{...b,receipt:{...b.receipt!,pool:"other"}}],[a,{...a,buys:30},b],
   [{...a,buys:1},b],[{...a,volume:null},b],[{...a,volume:100000},b],
   [a,{...b,receipt:{...b.receipt!,fields:{...b.receipt!.fields,mc:80000}}}]]){
   expect(evaluateEntry({...x,checks},now).ready).toBe(false);
 }
});
it("records one server-side surface, preserves it when the quote changes and rejects quarantined quotes",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
   await applyMigrations(db);
   const x=sample(Date.now());
   await client.query(`INSERT INTO tokens(mint,symbol,confidence,status,market_receipt,last_mcap_usd,last_price_usd,last_liq_usd,
     first_seen_at,mcap_at,price_at,rug_full_at,rugcheck_normalised,rug_insiders,insider_supply_pct,top10_pct,mint_revoked,freeze_revoked)
     VALUES($1,'TEST',88,'candidate',$2,55000,0.000055,22000,now()-interval '2 hours',$3,$3,$3,1,2,4,20,true,true)`,[mint,JSON.stringify(x.receipt),new Date(x.at)]);
   await client.query("INSERT INTO conf80_locks(mint,symbol,locked_at,entry_confidence,entry_mcap_usd,entry_liq_usd) VALUES($1,'TEST',now()-interval '3 minutes',85,42000,19000)",[mint]);
   await client.query("INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES($1,$2,$3)",
     ["rug:v4:"+mint,JSON.stringify({full:true,rugged:false,normalised:1,top10Pct:20,graphInsiders:2,insiderSupplyPct:4,totalHolders:240,mintRevoked:true,freezeRevoked:true}),new Date(x.at)]);
   for(const c of x.checks)await client.query("INSERT INTO token_checks(mint,stage,checked_at,payload) VALUES($1,'trade_recheck',$2,$3)",
    [mint,new Date(c.at),JSON.stringify({snap:{marketReceipt:c.receipt,buysM5:c.buys,sellsM5:c.sells,volM5:c.volume}})]);
   await client.query("UPDATE tokens SET name='Test token',image_url='https://cdn.example/test.png' WHERE mint=$1",[mint]);
   const now=Date.now();
   const desk=(await candidates(db,now))[0];
   expect(desk).toMatchObject({reasons:[],name:"Test token",imageUrl:"https://cdn.example/test.png"});
   const detail=await entryForMint(db,mint,now);
   expect(detail).toMatchObject({mint,score:desk.score,parts:desk.parts,reasons:desk.reasons,ready:desk.ready,mc:desk.mc,lockCap:desk.lockCap,imageUrl:desk.imageUrl});
   expect(await entryForMint(db,"missing-token",now)).toBeNull();
   expect(await inbox(db,mint)).toEqual([]);
   expect((await client.query("SELECT count(*)::int n FROM keel_entry_signals_v1")).rows).toEqual([{n:0}]);
   expect((await scanEntries(db)).surfaced).toBe(1);
   expect((await scanEntries(db)).surfaced).toBe(0);
   // Prior day is not a free reset: keep a previous alert less than 24 hours old.
   await client.query("UPDATE keel_entry_signals_v1 SET session_day=session_day-1,surfaced_at=surfaced_at-interval '1 minute',quote_at=quote_at-interval '1 minute' WHERE mint=$1",[mint]);
   expect((await scanEntries(db)).surfaced).toBe(0);
   // Exercise the same capture CTE used by both canonical writers.
   const packet=JSON.stringify([{mint,receipt:x.receipt,buys:60,sells:30,volume:5000}]);
   await db.execute(sql`WITH saved AS (SELECT mint,confidence FROM tokens WHERE mint=${mint}),
     captured AS (${captureEntryObservations(sql`jsonb_to_recordset(${packet}::jsonb) AS q0(mint text,receipt jsonb,buys int,sells int,volume float8)`)})
     SELECT mint FROM captured`);
   expect((await client.query("SELECT count(*)::int n FROM keel_entry_observations")).rows).toEqual([{n:1}]);
   await client.query("INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,payload) VALUES($1,$2,'test','fixture','{}')",[mint,new Date(x.at)]);
   expect((await candidates(db,Date.now()))[0].ready).toBe(false);
   const stored=await client.query<{evidence:Record<string,unknown>}>("SELECT evidence FROM keel_entry_signals_v1 WHERE mint=$1",[mint]);
   expect(stored.rows[0].evidence).not.toHaveProperty("imageUrl");
   expect(stored.rows[0].evidence).not.toHaveProperty("name");
   await client.query("UPDATE tokens SET last_mcap_usd=72000,image_url='https://cdn.example/new.png' WHERE mint=$1",[mint]);
   expect(await inbox(db)).toMatchObject([{entry:{mc:55000,lockCap:42000,name:"Test token",imageUrl:"https://cdn.example/new.png"}}]);
   expect(await inbox(db,mint)).toMatchObject([{entry:{mc:55000,lockCap:42000}}]);
   expect(await inbox(db,"missing-token")).toEqual([]);
   // Simulate a previous-day signal, with verified survival and genuinely better base evidence.
   await client.query("DELETE FROM market_quote_quarantine WHERE mint=$1",[mint]);
   await client.query("UPDATE keel_entry_signals_v1 SET surfaced_at=now()-interval '25 hours',quote_at=now()-interval '25 hours 1 minute',session_day=((now()-interval '25 hours') AT TIME ZONE 'Asia/Kolkata')::date,score=80,evidence=jsonb_set(evidence,'{baseScore}','80') WHERE mint=$1",[mint]);
   await client.query("UPDATE keel_entry_signal_guard SET last_surface_at=now()-interval '25 hours' WHERE mint=$1",[mint]);
   const fresh=sample(Date.now());
   await client.query("UPDATE tokens SET last_mcap_usd=55000,market_receipt=$2,mcap_at=$3,price_at=$3,rug_full_at=$3 WHERE mint=$1",[mint,JSON.stringify(fresh.receipt),new Date(fresh.at)]);
   await client.query("UPDATE market_cache SET fetched_at=$2 WHERE cache_key=$1",["rug:v4:"+mint,new Date(fresh.at)]);
   for(const c of fresh.checks)await client.query("INSERT INTO token_checks(mint,stage,checked_at,payload) VALUES($1,'trade_recheck',$2,$3)",
     [mint,new Date(c.at),JSON.stringify({snap:{marketReceipt:c.receipt,buysM5:c.buys,sellsM5:c.sells,volM5:c.volume}})]);
   for(const h of [22,16,10,4]){
     const at=Date.now()-h*3600000,r={...fresh.receipt!,observedAt:at,receivedAt:at};
     await client.query("INSERT INTO keel_entry_observations(mint,observed_at,pool,receipt,checked_at,buys,sells,volume) VALUES($1,$2,$3,$4,$2,60,30,5000)",[mint,new Date(at),pool,JSON.stringify(r)]);
   }
   expect((await candidates(db,Date.now()))[0]).toMatchObject({ready:true,survivalBonus:5,survivalBuckets:4});
   expect((await scanEntries(db)).surfaced).toBe(1);
   expect((await scanEntries(db)).surfaced).toBe(0);
   expect((await client.query("SELECT count(*)::int n FROM keel_entry_signals_v1")).rows).toEqual([{n:2}]);

 }finally{await client.close()}
},60000);

it("rolling cooldown, surviving windows, new evidence and current range are independent hard gates",()=>{
 const now=Date.now(),x=sample(now),old={at:now-86400000,score:80,quoteAt:now-86402000,baseScore:80,pool};
 const surv={buckets:4,minMc:15000,minLiq:8500,pool};
 const run=(p:Partial<Input>)=>evaluateEntry({...x,...p},now);
 expect(run({previous:{...old,at:now-86399999},survival:surv})).toMatchObject({ready:false,setupReady:true,survivalBonus:0});
 expect(run({previous:old,survival:surv})).toMatchObject({ready:true,survivalBonus:5,wave:"Returning survivor"});
 expect(run({previous:{...old,baseScore:100},survival:surv}).ready).toBe(false);
 expect(run({previous:old,survival:{...surv,buckets:3}}).ready).toBe(false);
 expect(run({lockConf:81,lockAt:now-86400001,survival:surv})).toMatchObject({ready:true,qualification:"Mature lock survivor",survivalBonus:0});
 expect(run({lockConf:81,lockAt:now-86400001,survival:{...surv,buckets:3}}).ready).toBe(false);
 expect(run({lockConf:81,lockAt:now-86400001,conf:84,survival:surv}).ready).toBe(false);
 expect(run({previous:old,survival:{...surv,minMc:10999}}).ready).toBe(false);
 expect(run({previous:old,survival:{...surv,minLiq:8499}}).ready).toBe(false);
 expect(run({previous:old,survival:surv,blocked:true}).ready).toBe(false);
 const sized=(mc:number)=>{const ratio=mc/55000;return run({cap:mc,price:mc/1e9,liq:mc/4,
   receipt:{...x.receipt!,fields:{...x.receipt!.fields,mc,price:mc/1e9,liq:mc/4}},
   checks:x.checks.map((c,i)=>({...c,receipt:{...c.receipt!,fields:{...c.receipt!.fields,
     mc:i===0?mc:c.receipt!.fields.mc!*ratio,price:i===0?mc/1e9:c.receipt!.fields.price!*ratio,liq:mc/4}}}))})};
 expect(sized(15000000).ready).toBe(true);
 expect(sized(15000001).ready).toBe(false);
});
