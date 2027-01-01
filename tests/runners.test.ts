import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {it,expect} from "vitest";
import * as schema from "@/lib/db/schema";
import {applyMigrations} from "@/lib/db/migrate";
import {loadPerformers,RUNNER_LIMIT} from "@/lib/ui/data";
it("returns exactly the top 30 distinct fresh market-cap runners with canonical metadata; excludes stale/future/pre-lock and out-of-band or relocked rows",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
 await applyMigrations(db);
 await client.exec(`
 INSERT INTO tokens(mint,symbol,name,image_url,first_seen_at,last_mcap_usd,price_at,confidence)
 SELECT 'runner'||n,'R'||n,'Runner '||n,'https://example.com/'||n||'.png',now()-interval '1 day',20000*n,now()-interval '1 minute',90 FROM generate_series(1,36) n;
 INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd,peak_mcap_usd,relock)
 SELECT mint,now()-interval '1 hour',90,20000,last_mcap_usd,last_mcap_usd*2,false FROM tokens;
 UPDATE tokens SET price_at=now()-interval '3 hours',last_mcap_usd=999999999 WHERE mint='runner36';
 UPDATE tokens SET price_at=now()+interval '1 hour',last_mcap_usd=999999999 WHERE mint='runner35';
 UPDATE tokens SET price_at=now()-interval '90 minutes',last_mcap_usd=999999999 WHERE mint='runner34';
 UPDATE conf80_locks SET relock=true WHERE mint='runner33';
 UPDATE conf80_locks SET entry_mcap_usd=16000000 WHERE mint='runner32';
 UPDATE tokens SET last_mcap_usd=18000 WHERE mint='runner31';
 INSERT INTO tokens(mint,symbol,first_seen_at,last_mcap_usd,price_at,confidence) VALUES('bonus','B',now()-interval '1 day',3000000,now()-interval '1 minute',95),('bonus2','B2',now()-interval '1 day',2500000,now()-interval '1 minute',95);
 INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd,peak_mcap_usd,relock) VALUES ('bonus',now()-interval '1 hour',95,1000000,3000000,5000000,false),('bonus2',now()-interval '1 hour',95,20000,2500000,5000000,false);
 `);
 const rows=await loadPerformers(db);
 expect(RUNNER_LIMIT).toBe(30);
 expect(rows).toHaveLength(30);
 expect(new Set(rows.map(r=>r.mint)).size).toBe(30);
 expect(rows[0]?.mint).toBe("bonus2");
 expect(rows[1]).toMatchObject({mint:"runner30",symbol:"R30",name:"Runner 30",image:"https://example.com/30.png",nowX:30,peakX:60});
 expect(rows.find(r=>r.mint==="bonus")).toBeDefined();
 expect(rows.every((r,i)=>i===0||r.nowX!<=rows[i-1].nowX!)).toBe(true);
 expect(rows.map(r=>r.mint)).not.toContain("runner36");
 expect(rows.map(r=>r.mint)).not.toContain("runner35");
 expect(rows.map(r=>r.mint)).not.toContain("runner34");
 expect(rows.map(r=>r.mint)).not.toContain("runner33");
 expect(rows.map(r=>r.mint)).not.toContain("runner32");
 expect(rows.map(r=>r.mint)).not.toContain("runner31");
 }finally{await client.close();}
},30000);
