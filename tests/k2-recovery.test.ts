import { PGlite } from "@electric-sql/pglite";
import { it, expect } from "vitest";
import { recoveryJoin, recoveryProjection, type Recovery } from "@/lib/recovery";
import { snapshotFromPairs, emptySnapshot } from "@/lib/market";
import { observedPricePatch } from "@/lib/pipeline";
import { jupRowFrom, snapshotFromJupiter } from "@/lib/market-fallback";
import { parseDex, parseJupToken } from "@/lib/capture/parsers";
import { parsePumpCoin } from "@/lib/logic/external";

it("keeps quote retrieval time on partial fallbacks and never manufactures price timestamps", () => {
  const old = "2020-01-01T00:00:00Z";
  const base = {...emptySnapshot("dexscreener"),priceUsd:1, observedAt:old};
  const mixed = snapshotFromJupiter(base,jupRowFrom({fdv:2000}));
  expect(mixed.capOrigin).toBe("jupiter.fdv");
  expect(observedPricePatch(mixed)).toEqual({lastPriceUsd:1,priceAt:new Date(old)});
  for (const priceObservedAt of [null,"invalid","2999-01-01"]) {
    expect(observedPricePatch({...base,priceObservedAt})).toEqual({});
  }
  expect(observedPricePatch({...base,priceUsd:0})).toEqual({});
});

it("preserves cap precedence and identifies provider even when the alternate pool supplies FDV", () => {
  const pair={baseToken:{address:"A"},fdv:200,marketCap:100};
  expect(snapshotFromPairs("A",[pair])).toMatchObject({mcapUsd:100,capOrigin:"dexscreener.marketCap"});
  expect(snapshotFromPairs("A",[{baseToken:pair.baseToken,liquidity:{usd:200}}, {...pair,marketCap:null}]))
    .toMatchObject({mcapUsd:200,capOrigin:"dexscreener.fdv"});
  expect(parseDex("A",[pair]).cap_origin).toBe("dexscreener.marketCap");
  expect(parseJupToken({id:"A",fdv:123}).cap_origin).toBe("jupiter.fdv");
  expect(parsePumpCoin({fdv:210})).toMatchObject({capOrigin:"pump.fun.fdv"});
});

it("ranks per field with exact SQL clocks and source-bound captures, without borrowing current token values", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE tokens(mint text,last_liq_usd float8,last_mcap_usd float8,last_price_usd float8);
      CREATE TABLE conf80_locks(mint text,locked_at timestamptz,entry_liq_usd float8,
        entry_gmgn_at timestamptz,entry_safety int,entry_momentum int,entry_flow int);
      CREATE TABLE token_score_history(id int,mint text,observed_at timestamptz,price_usd float8,
        mcap_usd float8,liq_usd float8,safety int,momentum int,flow int);
      CREATE TABLE capture_snapshots(id int,mint text,completed_at timestamptz,fields jsonb);
      CREATE TABLE capture_sources(snapshot_id int,mint text,source text,fetched_at timestamptz,status text,parsed jsonb);
      INSERT INTO tokens VALUES ('A',9999,null,null),('B',null,null,null),('C',null,null,null);
      INSERT INTO conf80_locks VALUES ('A','2020-01-01 12:00',null,null,null,null,null),('B','2020-01-01 12:00',null,null,null,null,null);
      INSERT INTO token_score_history VALUES
        (1,'A','2020-01-01 11:44:59.999999',1,100,1,12,7,null),
        (2,'A','2020-01-01 11:45',2,110,3,0,null,null),
        (3,'A','2020-01-01 12:00:00.000001',3,200,4,99,99,60),
        (4,'C','2020-01-01',5,300,10,null,null,null);
      INSERT INTO capture_snapshots VALUES (1,'A','2020-01-01 12:00','{"liq_usd":{"st":"landed","s":"dex","v":8}}'),
        (2,'B','2020-01-01 11:59','{"liq_usd":{"st":"landed","s":"dex","v":9}}');
      INSERT INTO capture_sources VALUES (1,'A','dex','2020-01-01 12:00','ok','{"liq_usd":8}'),
        (2,'B','dex','2020-01-01 12:05','ok','{"liq_usd":9}');
    `);
    const read=async(mint:string)=>{
      const {rows}=await db.query<Recovery>(`SELECT ${recoveryProjection} FROM tokens t LEFT JOIN conf80_locks c
        ON t.mint=c.mint ${recoveryJoin} WHERE t.mint=$1 AND recovered.field IS NOT NULL`,[mint]);
      return Object.fromEntries(rows.map(r=>[r.field,r]));
    };
    const a=await read("A");
    expect(a.entry_liq_usd).toMatchObject({value:8,class:"at_lock",source:"capture_sources"});
    expect(a.entry_safety).toMatchObject({value:0,class:"at_lock"});
    expect(a.entry_momentum).toMatchObject({value:7,class:"pre_lock_older"});
    expect(a.entry_flow).toMatchObject({value:60,class:"post_lock"});
    expect(a.last_liq_usd).toBeUndefined();
    expect(a.last_price_usd.value).toBe(3);
    expect(a.last_mcap_usd.value).toBe(200);
    const b=await read("B");
    expect(b.entry_liq_usd.class).toBe("post_lock");
    expect(b.entry_flow).toMatchObject({class:"missing",value:null,source:null,observed_at:null});
    const c=await read("C");
    expect(c.last_liq_usd).toMatchObject({class:null,value:10});
    expect(c.entry_liq_usd).toBeUndefined();
  } finally {await db.close();}
},30000);
