import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect,it,vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { enrollResearchWatch,readResearchEvidence } from "@/lib/research/collection";
import { requestResearchAi,runResearchAi,AI_HOURLY_BATCH,readSupplementalAi } from "@/lib/research/ai-worker";
const result={classification:"mixed" as const,summary:"Stored evidence is mixed.",observations:[{text:"A source claim exists.",sources:["fomo"]}],milestones:"No verified milestone in this sample.",gaps:["No FOMO receipt"],nextCheck:"Verify original source."};
it("keeps observation queue bounded and preserves immutable inputs, risk cohort and lock decisions",async()=>{
  const client=new PGlite(); const db=drizzle(client,{schema});
  vi.stubEnv("VERCEL_OIDC_TOKEN","test-only");
  try{
    await applyMigrations(db);
    await client.exec(`INSERT INTO tokens(mint,confidence,first_seen_at,last_checked_at,price_at,last_mcap_usd,insider_supply_pct)
      SELECT 'm'||i,90,now()-interval '2 hours',now(),now(),10000*i,35 FROM generate_series(1,8) i;
      INSERT INTO conf80_lock_ledger(mint,first_locked_at,first_entry_mcap_usd) VALUES('m8',now(),40000);
      INSERT INTO keel_research_theses(mint,thesis_id,published_at,evidence) SELECT 'm'||i,'1',now()-interval '1 hour','{"handle":"tester","text":"AI community project claims open source"}'::jsonb FROM generate_series(3,8) i;
      INSERT INTO token_lifecycle(mint,memory) VALUES('m1',jsonb_build_object('milestones',jsonb_build_array(jsonb_build_object('kind','dip','at',now()-interval '1 hour','mcapUsd',3000))));`);
    await enrollResearchWatch(db);
    const call=vi.fn(async(_evidence:unknown)=>({status:"ok",result,promptTokens:100,completionTokens:100,costUsd:.00005}));
    expect(await runResearchAi(db,call)).toMatchObject({attempted:AI_HOURLY_BATCH,stored:AI_HOURLY_BATCH});
    expect(call).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(call.mock.calls)).not.toMatch(/"last_mcap_usd"|"market"|"volume"|"deepnets"|"buyer_quality"/i);
    expect(await runResearchAi(db,call)).toEqual({skipped:"lease"});
    expect((await client.query("SELECT count(*)::int n FROM keel_research_ai_runs WHERE status='ok' AND jsonb_array_length(evidence)>0")).rows).toEqual([{n:4}]);
    const reviewed=(await readResearchEvidence(db)).filter(x=>x.ai?.result);
    expect(reviewed).toHaveLength(4);
    expect(reviewed[0].ai?.result?.classification).toBe("mixed");
    expect((await client.query("SELECT count(*)::int n FROM conf80_lock_ledger")).rows).toEqual([{n:1}]);
    expect((await client.query("SELECT min(confidence)::int n FROM tokens")).rows).toEqual([{n:90}]);
    await client.exec(`UPDATE pipeline_runs SET started_at=now()-interval '2 hours' WHERE route='research-ai';
      INSERT INTO tokens(mint,confidence,first_seen_at) VALUES('manual',1,now());
      INSERT INTO keel_pump_thesis_attempts(day,slot,mint,status,completed_at,evidence)
        VALUES ((now() AT TIME ZONE 'Asia/Kolkata')::date,1,'manual','ok',now(),'[{"id":"p","author":"alice","text":"Open source community catalyst."}]');`);
    await runResearchAi(db,call);
    expect(JSON.stringify(call.mock.calls)).toContain("Open source community catalyst.");
    expect((await readSupplementalAi(db,"manual")).result).not.toBeNull();
    expect((await client.query("SELECT count(*)::int n FROM keel_research_watch WHERE mint='manual'")).rows).toEqual([{n:0}]);
    const before=call.mock.calls.length;
    await client.exec("UPDATE pipeline_runs SET started_at=now()-interval '2 hours' WHERE route='research-ai'; UPDATE keel_research_ai_runs SET retry_after=now()+interval '1 hour' WHERE id=(SELECT min(id) FROM keel_research_ai_runs)");
    expect(await runResearchAi(db,call)).toEqual({skipped:"gateway cooldown"});
    expect(call).toHaveBeenCalledTimes(before);
  }finally{vi.unstubAllEnvs();await client.close();}
},90000);
it("uses one bounded gateway request and rejects fabricated source references",async()=>{
  vi.stubEnv("VERCEL_OIDC_TOKEN","test-only");
  try{
    const fetcher=vi.fn(async()=>Response.json({id:"generation-1",choices:[{message:{content:JSON.stringify(result)}}],usage:{prompt_tokens:100,completion_tokens:100,cost:.00005}}));
    expect(await requestResearchAi([{id:"fomo",data:{claim:"Community takeover claimed"}}],fetcher)).toMatchObject({status:"ok",result,generationId:"generation-1",costUsd:.00005});
    expect(await requestResearchAi([{id:"reference",data:{}}],fetcher)).toMatchObject({status:"invalid_output"});
    const rate=vi.fn(async()=>new Response("",{status:429,headers:{"retry-after":"7200"}}));
    const response=await requestResearchAi([{id:"fomo",data:null}],rate);
    expect(response.status).toBe("rate_limited");expect(Date.parse(response.retryAfter!)).toBeGreaterThan(Date.now()+7100000);
    expect(rate).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllEnvs();}
});

it("requests a structured schema and accepts fenced JSON without weakening evidence validation",async()=>{
  vi.stubEnv("VERCEL_OIDC_TOKEN","test-only");
  try{
    const fetcher=vi.fn(async(_url:unknown,_init?:RequestInit)=>Response.json({choices:[{message:{content:"```json\n"+JSON.stringify(result)+"\n```"}}]}));
    expect(await requestResearchAi([{id:"fomo",data:[{claim:"Community claim"}]}],fetcher)).toMatchObject({status:"ok",result});
    const body=JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body.response_format).toMatchObject({type:"json_schema",json_schema:{name:"keel_qualitative_review",schema:{type:"object"}}});
    expect(await requestResearchAi([{id:"identity",data:{name:"Sample"}}],fetcher)).toMatchObject({status:"invalid_output"});
  }finally{vi.unstubAllEnvs();}
});

it("rejects truncated gateway responses without extra calls",async()=>{
  vi.stubEnv("VERCEL_OIDC_TOKEN","test-only");
  try{
    const fetcher=vi.fn(async()=>Response.json({choices:[{finish_reason:"length",message:{content:JSON.stringify(result)}}]}));
    expect(await requestResearchAi([{id:"fomo",data:[{claim:"Community claim"}]}],fetcher)).toMatchObject({status:"invalid_output"});
    expect(fetcher).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllEnvs();}
});

