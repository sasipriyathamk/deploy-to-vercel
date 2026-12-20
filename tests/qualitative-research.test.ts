import { expect,it } from "vitest";
import { buildQualitativeWorkspace,qualitativeEvidence,qualitativeText,type ThesisReceipt } from "@/lib/research/qualitative";
import type { SocialReportView } from "@/lib/social-research/types";

it("separates thesis claims, safe links, keywords, and qualitative-only model inputs",()=>{
  const now=Date.now();
  const t:ThesisReceipt={id:"1",handle:"alice",text:"AI agent community takeover. Market cap $20k and volume exploding. https://github.com/example/project",publishedAt:now-1000,receivedAt:now,receiptKind:"archive",likes:2};
  const report={fetchedAt:now,posts:[],profiles:[],sources:[],narrative:{observations:[{source:"PumpFOMO",id:"p",author:"paid",text:"PUMPFOMO exclusive secret",at:now},{source:"FOMO",id:"1",author:"alice",text:t.text,at:t.publishedAt}],links:[{url:"https://github.com/example/project",kind:"repository",status:"observed",postIds:["FOMO:1"]}],webSearch:{results:[{url:"javascript:alert(1)",title:"bad",snippet:"bad"},{url:"https://deepnets.ai/example",title:"Deepnets",snippet:"bad"}]}}} as unknown as SocialReportView;
  const w=buildQualitativeWorkspace("EwkPf4TK4WYKsbnUE16jarJefQ9o2WY7ord4pnwbpump",[t],null,report,null,now);
  expect(w.theses).toHaveLength(1);
  expect(w.keywords.some(k=>k.keyword==="ai")).toBe(true);
  expect(w.keywords.some(k=>k.keyword==="volume")).toBe(false);
  expect(w.links.find(l=>l.kind==="repository")?.status).toBe("reference exists");
  expect(w.links.some(l=>l.url.includes("deepnets")||l.url.startsWith("javascript:"))).toBe(false);
  const ai=JSON.stringify(qualitativeEvidence(w,{name:"Example",symbol:"EX"}));
  expect(ai).toContain("AI agent community takeover");
  expect(ai).not.toMatch(/market cap|volume exploding|PUMPFOMO exclusive|deepnets.ai/i);
  expect(qualitativeText("Market cap $20k. Community takeover.")).toBe("Community takeover.");
});
it("does not treat missing links or theses as verified",()=>{
  const w=buildQualitativeWorkspace("mint",[],null,null,null,Date.now());
  expect(w.theses).toHaveLength(0);expect(w.keywords).toHaveLength(0);
  expect(w.links.every(l=>l.status==="lookup")).toBe(true);
});
