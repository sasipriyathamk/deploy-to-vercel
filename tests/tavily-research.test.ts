import { describe, expect, it, vi } from "vitest";
import {searchTavily} from "@/lib/social-research/tavily";
const mint="AGaMrsHMrdAJ6ZdFLQirUtFidMzAL8qufVfaDqnTpump";
describe("Tavily web evidence",()=>{
 it("calls one bounded basic search and distinguishes exact mint links from name-only evidence",async()=>{
 const fetcher=vi.fn(async (_url: RequestInfo|URL, init?:RequestInit)=>{const b=JSON.parse(String(init?.body));expect(b).toMatchObject({search_depth:"basic",max_results:5,include_raw_content:false,auto_parameters:false});return Response.json({results:[{url:"https://example.com/a",title:"Token",content:mint},{url:"https://example.com/b",title:"Rattle",content:"Programming language"},{url:"javascript:alert(1)",content:mint}]})});
 const report=await searchTavily("test",mint,fetcher);
 expect(fetcher).toHaveBeenCalledTimes(1);expect(report.state).toBe("ok");expect(report.results.map(x=>x.exactMint)).toEqual([true,false]);
 });
 it("does not call a provider when key missing and preserves errors",async()=>{
 const fetcher=vi.fn(async()=>new Response("",{status:429}));
 expect((await searchTavily(undefined,mint,fetcher)).state).toBe("skipped");expect(fetcher).not.toHaveBeenCalled();
 expect((await searchTavily("test",mint,fetcher)).detail).toBe("Tavily returned HTTP 429");
 });
});
