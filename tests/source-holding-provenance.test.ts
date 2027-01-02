import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {sql} from "drizzle-orm";
import {recordSourceHolding,mapToken} from "@/lib/db/repo";
import {prioritizeRpcBacklog} from "@/lib/logic/queue";
import type {AppDb} from "@/lib/db";
import type {NormalizedEvent} from "@/lib/logic/parse";
describe("source holding provenance and parse fairness",()=>{
 it("does not touch holdings from other wallets or older out-of-order RPC results",async()=>{
 const client=new PGlite(),db=drizzle(client) as unknown as AppDb;
 try{
 await db.execute(sql`CREATE TABLE tokens(mint text primary key,sniper_wallet text,sniper_still_holding boolean,sniper_holding_observed_at timestamptz,sniper_holding_slot bigint,sniper_holding_signature text)`);
 await db.execute(sql`INSERT INTO tokens(mint,sniper_wallet,sniper_still_holding) VALUES('mint','seed',true)`);
 const t=new Date(Date.now()-5000),event={mint:"mint",wallet:"seed",err:false,side:"sell",blockTime:t,slot:100,signature:"sell",tokenAfter:0} as NormalizedEvent;
 expect(await recordSourceHolding(db,{...event,wallet:"another",slot:101,tokenAfter:10})).toBe(false);
 expect(await recordSourceHolding(db,event)).toBe(true);
 expect(await recordSourceHolding(db,{...event,slot:99,blockTime:new Date(+t-1000),tokenAfter:10})).toBe(false);
 expect(await recordSourceHolding(db,{...event,slot:102,blockTime:new Date(+t+1000),tokenAfter:10,wallet:"another"})).toBe(false);
 const rows=await client.query<{sniper_still_holding:boolean}>("select sniper_still_holding from tokens");expect(rows.rows[0].sniper_still_holding).toBe(false);
 expect(mapToken({mint:"mint",sniper_still_holding:true}).sniperStillHolding).toBeNull();
 expect(mapToken({mint:"mint",sniper_still_holding:false,sniper_holding_observed_at:t}).sniperStillHolding).toBe(false);
 }finally{await client.close()}
 });
 it("reserves old jobs even in short invocations without ten batches",()=>{
 expect(prioritizeRpcBacklog(0,0)).toBe(true);expect(prioritizeRpcBacklog(0,120000)).toBe(false);expect(prioritizeRpcBacklog(0,600000)).toBe(true);expect(prioritizeRpcBacklog(9,120000)).toBe(true);
 });
});
