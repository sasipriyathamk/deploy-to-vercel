import {describe,it,expect} from "vitest";
import {suspiciousQuote} from "@/lib/logic/quote-integrity";
const now=Date.parse("2026-12-19T15:48:00Z");
const base={price:0.00001385,mc:13830,at:now-60000};
describe("quote integrity",()=>{
 it("rejects LADA-like 8,000x jump",()=>expect(suspiciousQuote({priceUsd:.1208,mcapUsd:120654349},base,now)).toBe("extreme_unconfirmed_move"));
 it("does not cap legitimate normal moves",()=>expect(suspiciousQuote({priceUsd:.0000277,mcapUsd:27660},base,now)).toBeNull());
 it("flags a sudden 15x move for confirmation",()=>expect(suspiciousQuote({priceUsd:.00020775,mcapUsd:207450},base,now)).toBe("extreme_unconfirmed_move"));
 it("flags inconsistent implied supply",()=>expect(suspiciousQuote({priceUsd:.00001385,mcapUsd:1383000},base,now)).toBe("price_market_cap_mismatch"));
 it("does not flag gradual 30x moves by absolute multiple",()=>expect(suspiciousQuote({priceUsd:.0004155,mcapUsd:414900},{...base,at:now-86400000},now)).toBeNull());
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { guardQuotes } from "@/lib/logic/quote-integrity";
import { emptySnapshot } from "@/lib/market";
import { stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";
import { gmgnRowFrom, snapshotFromGmgn } from "@/lib/market-fallback";
import {vi} from "vitest";

describe("quarantine corroboration requires real point-in-time source identity",()=>{
 it("only complete same-mint, same-pool where applicable, time-valid independent sources can release extreme moves",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);
  const t=Date.now(),fetched=new Date(t-1000),at=t-2000,iso=new Date(at).toISOString();
  const cases=["j-ok","j-wrong-mint","j-legacy","j-partial","j-future-fetch","j-future-observed","j-fdv","dex-ok","dex-wrong-pool","dex-legacy","dex-future-received","gmgn-ok","gmgn-legacy","gmgn-wrong-mint","gmgn-derived-cap","gmgn-future","same-source"];
  const want=["j-ok","dex-ok","gmgn-ok"];
  const q=(source:string)=>({...emptySnapshot(source),priceUsd:.015,mcapUsd:150000,observedAt:new Date(t).toISOString(),poolAddress:"pool-A"});
  const g=(mint:string)=>({src:"rank",quoteMint:mint,quoteReceivedAt:at,at,priceUsd:.015,mcapUsd:150000});
  const j=(mint:string)=>({mint,price:.015,mcap:150000,at:iso,capOrigin:"jupiter.marketCap"});
  const d=(mint:string,pool="pool-A")=>stampSnapshotReceipt({...q("dexscreener"),baseMint:mint,poolAddress:pool,capOrigin:"dexscreener.marketCap"},mint,"pool",at);
  const fetch=vi.fn(()=>Promise.reject(new Error("guard must not fetch HTTP")));vi.stubGlobal("fetch",fetch);
  try{
   for(const mint of cases){
    let gp:Record<string,unknown>|null=null,jp:unknown=null,dp:unknown=null,jf=fetched;
    if(mint.startsWith("j-"))jp=j(mint);
    if(mint==="j-wrong-mint")jp=j("other");
    if(mint==="j-legacy")jp={...j(mint),mint:undefined};
    if(mint==="j-partial")jp={...j(mint),mcap:null};
    if(mint==="j-future-fetch")jf=new Date(t+100000);
    if(mint==="j-future-observed")jp={...j(mint),at:new Date(t+100000).toISOString()};
    if(mint==="j-fdv")jp={...j(mint),capOrigin:"jupiter.fdv"};
    if(mint.startsWith("dex-"))dp=d(mint);
    if(mint==="dex-wrong-pool")dp=d(mint,"pool-B");
    if(mint==="dex-legacy")dp={...d(mint),marketReceipt:null};
    if(mint==="dex-future-received"){const v=d(mint);dp={...v,marketReceipt:{...v.marketReceipt!,receivedAt:t+100000}};}
    if(mint.startsWith("gmgn-"))gp=g(mint);
    if(mint==="gmgn-legacy")gp={...g(mint),quoteMint:undefined,quoteReceivedAt:undefined};
    if(mint==="gmgn-wrong-mint")gp=g("other");
    if(mint==="gmgn-derived-cap")gp={...g(mint),src:"info"};
    if(mint==="gmgn-future")gp={...g(mint),quoteReceivedAt:t+100000};
    if(mint==="same-source")dp=d(mint);
    await db.execute(sql`INSERT INTO tokens(mint,status,last_price_usd,last_mcap_usd,price_at,gmgn,gmgn_at) VALUES(${mint},'watching',.001,10000,${new Date(t-60000)},${JSON.stringify(gp)}::jsonb,${fetched})`);
    if(jp)await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES(${"jupq:"+mint},${JSON.stringify(jp)}::jsonb,${jf})`);
    if(dp)await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES(${"dex:"+mint},${JSON.stringify(dp)}::jsonb,${fetched})`);
   }
   const out=await guardQuotes(db,new Map(cases.map(m=>[m,q(m.startsWith("dex-")?"jupiter":"dexscreener")])),"dexscreener");
   expect([...out.keys()]).toEqual(want);
   const bad=await pg.query<{mint:string}>("SELECT mint FROM market_quote_quarantine ORDER BY mint");expect(bad.rows.map(r=>r.mint)).toEqual(cases.filter(m=>!want.includes(m)).sort());
   expect(fetch).not.toHaveBeenCalled();
   // Market cap from GMGN info price*supply is not a direct provider market-cap field.
   const s=gmgnRowFrom({src:"info",at,priceUsd:.015,mcapUsd:150000})!;
   const legacy=snapshotFromGmgn(q("none"),s,"gmgn-info");expect(legacy.marketReceipt).toBeNull();expect(legacy.mcapUsd).toBe(150000);expect(legacy.priceObservedAt).toBeNull();
   const known=snapshotFromGmgn(q("none"),{...s,quoteMint:"gmgn-info",quoteReceivedAt:at},"gmgn-info");expect(known.marketReceipt?.capOrigin).toBe("gmgn.estimatedSupply");
   const direct=snapshotFromGmgn(q("none"),{...s,quoteMint:"gmgn-info",quoteReceivedAt:at,capOrigin:"gmgn.marketCap"},"gmgn-info");expect(direct.marketReceipt?.capOrigin).toBe("gmgn.marketCap");
  }finally{vi.unstubAllGlobals();await pg.close()}
 },120000);
});
