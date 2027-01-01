import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {it,expect} from "vitest";
import * as schema from "@/lib/db/schema";
import {applyMigrations} from "@/lib/db/migrate";
import {loadGraduationWatch,graduationForMint,graduationRecheckMints} from "@/lib/graduation/watch";
import {prioritizeMomentumRechecks} from "@/lib/db/repo";
import {sql} from "drizzle-orm";

it("requires captured curve before AMM, excludes stale curve regressions, quarantines, post-capture buys, dead and archived; rotates surviving candidates without extra slots",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
 await applyMigrations(db);
 await client.exec(`
 INSERT INTO wallets(address) VALUES('tracked');
 INSERT INTO tokens(mint,symbol,status,graduated,confidence,first_seen_at,first_seen_received_at,last_checked_at,last_mcap_usd,last_liq_usd,mcap_at,price_at,gmgn_at,gmgn)
 SELECT mint,mint,'watching',true,65,now()-interval '3 days',now()-interval '3 days',now()-interval '45 minutes',25000,12000,now()-interval '45 minutes',now()-interval '45 minutes',now(),
 jsonb_build_object('exchange','pump_amm','at',floor(extract(epoch FROM now())*1000),'mcapUsd',25000,'liqUsd',12000) FROM (VALUES ('alive'),('dead'),('archived'),('after'),('reverse'),('sourceonly'),('quarantine'),('stale'),('direct'),('future'),('latebuy'),('attempted'),('old-survivor')) v(mint);
 UPDATE tokens SET last_mcap_usd=4000,last_liq_usd=2000,gmgn=NULL WHERE mint='dead';
 UPDATE tokens SET status='archived' WHERE mint='archived';
 UPDATE tokens SET mcap_at=now()-interval '3 hours',price_at=now()-interval '3 hours' WHERE mint='stale';
 UPDATE tokens SET first_seen_at=now()-interval '10 days',first_seen_received_at=now()-interval '10 days' WHERE mint='old-survivor';
 INSERT INTO raw_events(signature,wallet,block_time,ingested_at,mint,side) SELECT mint,'tracked',now()-interval '4 days',CASE WHEN mint='latebuy' THEN now()-interval '1 hour' ELSE now()-interval '3 days' END,mint,'buy' FROM tokens WHERE mint<>'sourceonly';
 INSERT INTO token_score_history(mint,source,observed_at,confidence,mcap_usd,liq_usd,metrics)
 SELECT mint,'rank',now()-interval '47 hours',65,13000,7000,'{"exchange":"pump"}'::jsonb FROM tokens WHERE mint NOT IN ('after','direct')
 UNION ALL SELECT mint,'rank',CASE WHEN mint='reverse' THEN now()-interval '48 hours' WHEN mint='future' THEN now()+interval '1 hour' ELSE now()-interval '25 hours' END,65,22000,10000,'{"exchange":"pump_amm"}'::jsonb FROM tokens WHERE mint<>'direct';
 INSERT INTO token_checks(mint,checked_at,stage,payload) VALUES ('direct',now()-interval '45 hours','t0','{"dexId":"pumpfun","mcapUsd":12000}'),('direct',now()-interval '24 hours','trade_recheck','{"snap":{"dexId":"pumpswap","mcapUsd":24000,"liqUsd":11000}}'),('attempted',now()-interval '2 minutes','gain_refresh_unavailable','{}');
 INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,payload)
 SELECT mint,observed_at,'rank','bad','{}' FROM token_score_history WHERE mint='quarantine' AND metrics->>'exchange'='pump_amm';
 `);
 const board=await loadGraduationWatch(db);
 expect(board.total).toBe(7); // alive, dead, archived, stale, direct, attempted, old-survivor
 expect(board.ready).toBe(4);expect(board.unlockedReady).toBe(4); expect(board.low).toBe(1);expect(board.stale).toBe(1);expect(board.archived).toBe(1);
 expect(board.rows.map(r=>r.mint)).toEqual(expect.arrayContaining(["alive","direct","attempted","old-survivor"]));
 expect(board.survived24h).toBe(4);
 for(const mint of ["after","reverse","sourceonly","quarantine","future","latebuy"])expect(await graduationForMint(db,mint)).toBeNull();
 expect(await graduationForMint(db,"direct")).toMatchObject({curveMc:12000,ammMc:24000,ammVenue:"pumpswap",state:"market-ready"});
 const mints=await graduationRecheckMints(db,10);
 expect(mints).toEqual(expect.arrayContaining(["alive","direct","stale","old-survivor"]));
 for(const mint of ["dead","archived","after","reverse","sourceonly","quarantine","future","latebuy","attempted"])expect(mints).not.toContain(mint);
 const base=["a","b","c","d","e","f","g","h","i","j"];
 const chosen=await prioritizeMomentumRechecks(db,base);
 expect(chosen).toHaveLength(base.length);expect(chosen.slice(0,2).every(x=>mints.includes(x))).toBe(true);
 expect((await db.execute(sql`SELECT count(*)::int n FROM conf80_locks`)).rows[0]?.n).toBe(0);
 }finally{await client.close();}
},60000);
