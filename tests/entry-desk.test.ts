import {expect,it} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {marketReceipt} from "@/lib/logic/market-receipt.mjs";
import {evaluateEntry,type Input} from "@/lib/signals/entry";
import {scanEntries,candidates,inbox} from "@/lib/signals/store";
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
   holders:240,rug:1,rugAt:at,revoked:true,born:at-7200000,flow:80,flowAt:at};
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
   for(const c of x.checks)await client.query("INSERT INTO token_checks(mint,stage,checked_at,payload) VALUES($1,'trade_recheck',$2,$3)",
    [mint,new Date(c.at),JSON.stringify({snap:{marketReceipt:c.receipt,buysM5:c.buys,sellsM5:c.sells,volM5:c.volume}})]);
   await client.query("UPDATE tokens SET name='Test token',image_url='https://cdn.example/test.png' WHERE mint=$1",[mint]);
   expect((await candidates(db,Date.now()))[0]).toMatchObject({reasons:[],name:"Test token",imageUrl:"https://cdn.example/test.png"});
   expect((await scanEntries(db)).surfaced).toBe(1);
   expect((await scanEntries(db)).surfaced).toBe(0);
   await client.query("INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,payload) VALUES($1,$2,'test','fixture','{}')",[mint,new Date(x.at)]);
   expect((await candidates(db,Date.now()))[0].ready).toBe(false);
   const stored=await client.query<{evidence:Record<string,unknown>}>("SELECT evidence FROM keel_entry_signals_v1 WHERE mint=$1",[mint]);
   expect(stored.rows[0].evidence).not.toHaveProperty("imageUrl");
   expect(stored.rows[0].evidence).not.toHaveProperty("name");
   await client.query("UPDATE tokens SET last_mcap_usd=72000,image_url='https://cdn.example/new.png' WHERE mint=$1",[mint]);
   expect(await inbox(db)).toMatchObject([{entry:{mc:55000,lockCap:42000,name:"Test token",imageUrl:"https://cdn.example/new.png"}}]);
 }finally{await client.close()}
},60000);
