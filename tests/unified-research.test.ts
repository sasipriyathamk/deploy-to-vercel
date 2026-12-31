import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { it,expect,vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { enrollResearchWatch,runResearchCollection,readResearchEvidence,summarizeTheses } from "@/lib/research/collection";
import { refreshResearchTheses } from "@/lib/fomo/theses";
vi.mock("@/lib/fomo/theses",()=>({refreshResearchTheses:vi.fn(async()=>({ok:true,log:{v:2,fetchedAt:Date.now(),items:[{id:"1",at:Date.now()-60000,handle:"researcher",text:"Community CTO and liquidity",likes:0,mcap:10000}],total:1,preLock:null},cached:false,stale:false}))}));
it("captures distinct lock cohorts, immutable observations and bounded shared evidence",async()=>{
  const client=new PGlite();
  const db=drizzle(client,{schema});
  vi.stubEnv("FOMO_PRIVY_REFRESH_TOKEN","test-only");
  vi.stubEnv("FOMO_COLLECTION_ENABLED","1");vi.stubEnv("FOMO_PROVIDER_ENABLED","1");
  try {
    await applyMigrations(db);
    await client.exec(`INSERT INTO tokens(mint,confidence,first_seen_at,last_checked_at,price_at,last_mcap_usd,last_price_usd,insider_supply_pct)
      VALUES ('a',93,now()-interval '2 hours',now(),now(),20000,0.00002,35),
      ('b',89,now()-interval '2 hours',now(),now(),30000,0.00003,5),
      ('c',70,now()-interval '2 hours',now(),now(),15000,0.000015,5);
      INSERT INTO conf80_lock_ledger(mint,first_locked_at,first_entry_mcap_usd) VALUES('b',now(),15000);
      INSERT INTO keel_deepnets_reviews(mint,status) VALUES('a','risky');
      INSERT INTO deepnets_api_attempts(mint,endpoint,state,fetched_at) VALUES('a','summary','ok',now());`);
    await enrollResearchWatch(db);
    expect((await readResearchEvidence(db)).map(r=>r.mint).sort()).toEqual(["a","b"]);
    await client.exec("UPDATE tokens SET price_at=clock_timestamp(), last_mcap_usd=40000 WHERE mint='a'");
    await enrollResearchWatch(db);
    await enrollResearchWatch(db);
    expect((await client.query("SELECT count(*)::int n FROM keel_research_quotes")).rows).toEqual([{n:1}]);
    expect(await runResearchCollection(db)).toMatchObject({fetched:2,failed:0});
    expect(await runResearchCollection(db)).toEqual({skipped:"lease"});
    expect(refreshResearchTheses).toHaveBeenCalledTimes(2);
    const [a]=await readResearchEvidence(db,"a");
    expect(a).toMatchObject({locked:false,referenceMc:20000,mc:40000,peak:40000,theses:1,authors:1,deepnetsStatus:"risky",deepnetsReports:1});
    expect(a.veto).toContain("insider supply");
    expect(a.note).toContain("CTO / takeover");
    const [b]=await readResearchEvidence(db,"b");
    expect(b.locked).toBe(true);
    expect((await client.query("SELECT count(*)::int n FROM conf80_lock_ledger")).rows).toEqual([{n:1}]);
    expect((await client.query("SELECT count(*)::int n FROM keel_research_theses WHERE received_at>=published_at")).rows).toEqual([{n:2}]);
    await client.exec("UPDATE pipeline_runs SET started_at=now()-interval '6 minutes'; UPDATE keel_research_fomo_runs SET status='rate_limited' WHERE mint='a'");
    expect(await runResearchCollection(db)).toEqual({skipped:"provider cooldown"});
    expect(refreshResearchTheses).toHaveBeenCalledTimes(2);
  } finally {vi.unstubAllEnvs();await client.close();}
},45000);
it("does not treat thesis keywords as confirmed events",()=>{
  expect(summarizeTheses([{text:"AI agent, CTO"}],1)).toContain("Poster claims unverified");
  expect(summarizeTheses([],0)).toContain("No theses");
});
