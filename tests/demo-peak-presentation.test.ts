import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {describe,expect,it} from "vitest";
import {TokenResearchBrief} from "@/components/ui/token-research-brief";
import type {ComponentProps} from "react";

const now=Date.parse("2026-12-31T19:50:00Z"),clock=now-60_000;
function brief(peak:number|null,peakClock:number|null){
 const props={detail:{item:{lock:{entry:29_100,at:now-120_000,peak},mcap:30_200,priceAt:now-30_000,peakX:1.04},storedClockEvidence:{peakMcapAt:peakClock},liq:10_600,lockPeakAt:null,lockHit2xAt:null},workspace:{theses:[],links:[],keywords:[],metadataAt:null,reportAt:null,description:null},research:null,quality:null,available:true,cacheAt:null,life:null,now,walletHistory:null,walletDays:90} as unknown as ComponentProps<typeof TokenResearchBrief>;
 return renderToStaticMarkup(createElement(TokenResearchBrief,props));
}
describe("reviewer brief peak provenance",()=>{
 it("shows cap and its actual clock apart from stored ratio",()=>{const html=brief(29_100,clock);expect(html).toContain('<small>Stored lock peak cap</small><strong>$29.1K</strong><small>Observed ');expect(html).toContain('<dt>Stored peak ratio</dt><dd>1.04x</dd>');expect(html).toContain('it is not tied to the stored peak cap or an exact observation clock');expect(html).not.toContain('Observed lock peak');});
 it("never attaches a missing, future, or cap-less peak clock",()=>{expect(brief(29_100,null)).toContain('Exact peak clock unknown');expect(brief(29_100,now+1)).toContain('Exact peak clock unknown');expect(brief(null,clock)).toContain('<small>Stored lock peak cap</small><strong>—</strong><small>Exact peak clock unknown');});
});
