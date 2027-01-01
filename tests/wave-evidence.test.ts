import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {it,expect} from "vitest";
import * as schema from "@/lib/db/schema";
import {applyMigrations} from "@/lib/db/migrate";
import {readWaveEvidence,refreshWaveEvidenceBatch} from "@/lib/lifecycle/wave-evidence";
import {momentumRecheckMints,prioritizeMomentumRechecks} from "@/lib/db/repo";
import {syncTokenLifecycle} from "@/lib/lifecycle/sync";
import {sql} from "drizzle-orm";

it("replays past 400 with exact cursor, quarantines excluded, preserves frozen scores and bounds early rechecks",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
  await applyMigrations(db);
  await client.exec(`
   INSERT INTO wallets(address) VALUES('tracked');
   INSERT INTO tokens(mint,status,confidence,score,first_seen_at,first_seen_mcap_usd,first_seen_quote_at,last_checked_at,last_mcap_usd,price_at,gmgn_at,gmgn)
   SELECT mint,'watching',75,75,now()-interval '5 hours',20000,now()-interval '5 hours',now()-interval '20 minutes',20000,now()-interval '20 minutes',now(),
      jsonb_build_object('src','rank','at',floor(extract(epoch from now())*1000),'mcapUsd',32000,'liqUsd',15336,'momentum',80)
   FROM (VALUES ('runner'),('early'),('bad'),('untracked'),('stale')) v(mint);
   INSERT INTO raw_events(signature,wallet,mint,side) SELECT mint,'tracked',mint,'buy' FROM tokens WHERE mint<>'untracked';
   UPDATE tokens SET gmgn=jsonb_set(gmgn,'{liqUsd}','8000') WHERE mint='bad';
   UPDATE tokens SET gmgn=jsonb_set(gmgn,'{at}',to_jsonb(floor(extract(epoch from now()-interval '1 hour')*1000))) WHERE mint='stale';
   INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd,peak_mcap_usd)
   VALUES ('runner',now()-interval '4 hours',90,20000,32000,40000);
   UPDATE tokens SET confidence=90,last_mcap_usd=32000,price_at=now()-interval '1 minute' WHERE mint='runner';
   INSERT INTO token_lifecycle(mint,stage,archetype) VALUES('runner','active','fresh');
   INSERT INTO token_score_history(mint,observed_at,source,confidence,mcap_usd,liq_usd,metrics)
   SELECT 'runner',now()-interval '3 hours'+((n/2)*interval '10 seconds')+(n%2)*interval '1 microsecond','rank',90,
     CASE WHEN n<=400 THEN 20000 WHEN n<=500 THEN 40000 WHEN n<=520 THEN 20000 ELSE 32000 END,12000,
     jsonb_build_object('createdAt',extract(epoch FROM now()-interval '6 hours')) FROM generate_series(1,530) n;
   INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,payload)
   SELECT 'runner',observed_at,'rank','bad','{}'::jsonb FROM token_score_history WHERE mint='runner' ORDER BY id LIMIT 1;
  `);
  const x=await readWaveEvidence(db,"runner",Date.now()+15000,true);
  expect(x.status).toBe("current");expect(x.evidence?.historyRows).toBe(530);
  expect(x.evidence?.excludedRows).toBe(1);
  expect(x.evidence?.episodes).toHaveLength(1);
  expect(x.evidence?.episodes[0]).toMatchObject({phase:"post-lock",drawdownPct:50,high:{mc:40000},floor:{mc:20000},recovery:{mc:32000}});
  expect(await momentumRecheckMints(db,6)).toEqual(["early"]);
  const base=["a","b","c","d","e"];
  expect(await prioritizeMomentumRechecks(db,base)).toEqual(["early","a","b","c","d"]);
  await syncTokenLifecycle(db,"runner",{rescore:false});
  const c=await db.execute(sql`SELECT memory->'wave_v2'->>'version' version FROM token_lifecycle WHERE mint='runner'`);
  expect(c.rows[0]?.version).toBe("2");
  const r=await refreshWaveEvidenceBatch(db,Date.now()+15000);expect(r.updated).toBeGreaterThanOrEqual(0);
  const score=await db.execute(sql`SELECT score FROM tokens WHERE mint='runner'`);
  expect(score.rows[0]?.score).toBe(75);
 }finally{await client.close();}
},60000);
