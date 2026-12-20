import { expect,it } from "vitest";
import { compactBoard } from "@/lib/diamond/compact";
import type { Candidate,Signal } from "@/lib/diamond/types";
it("keeps sort/filter inputs while omitting full duplicated history",()=>{
 const first={at:"2026-12-16T00:00:00Z",mc:10000,source:"Lock",lock:true,confidence:85};
 const latest={...first,at:"2026-12-20T00:00:00Z",mc:20000,source:"Dex",lock:false,price:.00002,liq:15000};
 const make=(kind:Signal["kind"],at:string):Signal=>({kind,at,mc:20000,reason:"observed",peak:2,low:.8,latest:1.1});
 const row:Candidate={mint:"a",symbol:"A",first,latest,peakMc:50000,score:60,coverage:70,risks:[],evidence:["one","two","three"],stale:false,
   metadata:{name:"Test"},locks:[first],signals:[make("Momentum","2026-12-19T00:00:00Z"),make("Momentum","2026-12-18T00:00:00Z"),make("Social","2026-12-20T00:00:00Z")]};
 const full={updatedAt:latest.at,rows:[row]};
 const compact=compactBoard(full);
 expect(compact.rows[0]).toMatchObject({first:{confidence:85},latest,metadata:row.metadata,locks:[],signals:[row.signals[2],row.signals[0]]});
 expect(full.rows[0].locks).toHaveLength(1);
 expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(full).length);
});
