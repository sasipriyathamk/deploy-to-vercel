import {it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import {applyMigrations} from "@/lib/db/migrate";
import {candidates,inbox,entryForMint} from "@/lib/signals/store";
import {archiveConfirmedDormant,quietPair} from "@/lib/signals/dormancy";
import {marketReceipt} from "@/lib/logic/market-receipt.mjs";
import {entryState,notifyRecorded,safetyRefreshCandidate} from "@/lib/signals/entry-state";
import {gainRefreshMints,reviveCandidates} from "@/lib/db/repo";
import {omegaWindow,entryQuoteTargets} from "@/lib/omega/refresh";

it("covers 203 runners independently of confidence or quote readiness, excludes dead non-runners, and archives only verified quiet tokens",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
  await applyMigrations(db);
  await client.exec(`
    INSERT INTO tokens(mint,status,confidence,first_seen_at,last_mcap_usd,price_at,mcap_at)
    SELECT 'run'||n,'watching',CASE WHEN n%2=0 THEN 60 ELSE 85 END,now()-interval '2 days',30000+n,now()-interval '10 minutes',now()-interval '10 minutes' FROM generate_series(1,203) n;
    INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd)
    SELECT mint,now()-interval '1 day',85,20000,last_mcap_usd FROM tokens;
    INSERT INTO tokens(mint,status,confidence,first_seen_at,last_mcap_usd,price_at,mcap_at)
    SELECT 'dead'||n,'watching',85,now()-interval '2 days',4000,now()-interval '1 minute',now()-interval '1 minute' FROM generate_series(1,240) n;
  `);
  await client.exec("UPDATE tokens SET last_liq_usd=15000 WHERE mint LIKE 'run%'");
  const targets=await entryQuoteTargets(db);
  expect(targets).toHaveLength(30);expect(targets.every(r=>r.runner)).toBe(true);
  const rows=await candidates(db,Date.now());
  expect(rows).toHaveLength(203);expect(rows.every(r=>r.runnerMultiple!>1&&r.runnerTotal===203)).toBe(true);
  expect(rows.some(r=>r.conf===60)).toBe(true);expect(rows.every(r=>!r.ready)).toBe(true);
  expect(await entryForMint(db,"dead10",Date.now())).toMatchObject({mint:"dead10",ready:false,runnerMultiple:null});
  const now=Date.now(),at=now-60000,old=at-3600000;
  const make=(mint:string,time:number,mc:number,vol:number|null)=>marketReceipt({mint,baseMint:mint,source:"dexscreener",pool:"pool",observedAt:time,receivedAt:time,capOrigin:"dexscreener.marketCap",mc,price:mc/1e9,liq:2000,volH1:vol,changeH1:0})!;
  for(const mint of ["dead1","dead2","dead3","dead4","dead5"]){
    const cur=make(mint,at,4000,100),prev=make(mint,old,mint==="dead3"?2000:4100,mint==="dead4"?null:100);
    await client.query("UPDATE tokens SET market_receipt=$2,price_at=$3,mcap_at=$3 WHERE mint=$1",[mint,JSON.stringify(cur),new Date(at)]);
    if(mint!=="dead5")await client.query("INSERT INTO token_checks(mint,stage,checked_at,payload) VALUES($1,'gain_refresh',$2,$3)",[mint,new Date(old),JSON.stringify({snap:{marketReceipt:prev}})]);
    expect(quietPair(mint,cur,prev,now)).toBe(mint!=="dead3"&&mint!=="dead4");
  }
  await client.exec(`INSERT INTO wallets(address,label,enabled) VALUES('wallet','W',true);
    INSERT INTO raw_events(signature,wallet,mint,side,block_time) VALUES('buy','wallet','dead2','buy',now());
    INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd) VALUES('dead1',now()-interval '1 day',85,21000,4000);`);
  expect(await archiveConfirmedDormant(db)).toBe(1);
  expect((await client.query("SELECT mint,archive_reason FROM tokens WHERE status='archived'")).rows).toEqual([{mint:"dead1",archive_reason:"quiet_sub5k_24h"}]);
  expect((await client.query("SELECT count(*)::int n FROM token_checks WHERE mint='dead1' AND stage='archive'")).rows).toEqual([{n:1}]);
  expect((await client.query("SELECT entry_mcap_usd FROM conf80_locks WHERE mint='dead1'")).rows).toEqual([{entry_mcap_usd:21000}]);
  expect(await archiveConfirmedDormant(db)).toBe(0);
  expect(await reviveCandidates(db,50)).not.toContain("dead1");
  expect((await omegaWindow(db)).map(r=>r.mint)).not.toContain("dead1");
  expect((await gainRefreshMints(db,10)).slice(0,8).every(m=>m.startsWith("run"))).toBe(true);
  await client.exec("INSERT INTO raw_events(signature,wallet,mint,side,block_time) VALUES('revive','wallet','dead1','buy',now())");
  expect(await reviveCandidates(db,50)).toContain("dead1");
  expect(await inbox(db)).toEqual([]);
  const e=rows[0];
  expect(entryState({...e,reasons:["Incomplete or stale safety checks"]},now)).toBe("Data pending");
  const near={...e,at:now-2000,score:70,qualification:"Tracked buyers",move:-2,safetyAt:now-7200000,reasons:["Incomplete or stale safety checks","Move declining, extended or inconsistent","Score below 80"]};
  expect(safetyRefreshCandidate([near],now)?.mint).toBe(e.mint);
  expect(safetyRefreshCandidate([{...near,move:-35}],now)).toBeUndefined();
  expect(safetyRefreshCandidate([{...near,reasons:[...near.reasons,"Risk check · insider concentration"]}],now)).toBeUndefined();
  expect(safetyRefreshCandidate([{...near,cooldownUntil:now+10000}],now)).toBeUndefined();
  expect(near.ready).toBe(false);
  const event={at:now-1000,entry:{...e,at:now-2000},followup:null};
  expect(notifyRecorded(event,now,now-3000,0)).toBe(true);
  expect(notifyRecorded(event,now,now-3000,event.at)).toBe(false);
  expect(notifyRecorded(event,now,now,0)).toBe(false);
 }finally{await client.close()}
},60000);
