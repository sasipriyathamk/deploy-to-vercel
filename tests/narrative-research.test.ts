import { describe, expect, it } from "vitest";
import { buildNarrative, validateRepositories } from "@/lib/social-research/narrative";
import { readPumpWithFallback } from "@/lib/social-research/pump";
import type { SocialProfileView } from "@/lib/social-research/types";
const profile = (kind: SocialProfileView["kind"], url:string|null, linkMatch:SocialProfileView["linkMatch"]):SocialProfileView=>({kind,url,linkMatch,handle:null,followers:null,bio:null,joinedAt:null,usernameChanges:null,verified:null,country:null,redFlags:[],error:null});
describe("narrative research",()=>{
 it("deduplicates source ids, keeps author and timestamp provenance, separates website score",()=>{
 const p={source:"FOMO",id:"1",author:"one",text:"AI formal verification https://github.com/anthropics/rattle?utm_source=abc",at:10};
 const n=buildNarrative([p,p,{...p,id:"2",at:30}], [profile("website","https://example.com","unknown")], [{source:"X",state:"error",detail:"400"}],20,40,"mint");
 expect(n.observations).toHaveLength(2); expect(n.feeds[0]).toMatchObject({posts:2,authors:1,beforeLock:1});expect(n.parts.presence).toBe(3);expect(n.parts.evidence).toBe(0);expect(n.links).toHaveLength(1);expect(n.links[0].status).toBe("unverified");expect(n.coverage.error).toBe(1);
 });
 it("leaves no evidence unknown and never penalises a missing social",()=>{
 expect(buildNarrative([],[],[],10,20,"mint").score).toBeNull();
 expect(buildNarrative([], [profile("telegram","https://t.me/example","mismatch")],[],10,20,"mint").score).toBe(3);
 });
 it("only verifies repository existence",async()=>{
 const n=buildNarrative([{source:"FOMO",id:"1",author:"a",text:"https://github.com/anthropics/rattle",at:1}],[],[],null,2,"mint");
 await validateRepositories(n,async ()=>Response.json({full_name:"anthropics/rattle"}));
 expect(n.links[0]).toMatchObject({status:"observed",detail:"Repository existence confirmed; no token affiliation verified."});
 });
 it("labels a zero-credit thesis failure fallback and never retries unknown charge",async()=>{
 const ping=()=>new Response("",{headers:{"x-credits-remaining":"100"}});
 const responses=[ping(),new Response("",{status:503,headers:{"x-credits-cost":"0"}}),ping(),Response.json({data:{callouts:[]}},{headers:{"x-credits-cost":"4"}})];
 const response=await readPumpWithFallback("test","mint","theses",async()=>responses.shift()!);
 expect(response).toMatchObject({actualKind:"callouts",requestedKind:"theses",cost:"4"});
 const unknown=[ping(),new Response("",{status:503})];
 expect((await readPumpWithFallback("test","mint","theses",async()=>unknown.shift()!)).actualKind).toBe("theses");
 });
});
