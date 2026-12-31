import { syncTokenLifecycle } from "@/lib/lifecycle/sync";
import { daily, recordEvidence } from "../src/lib/desk/evidence";
import { day as dateKey } from "../src/lib/desk/model";
import { it, expect, vi, afterEach } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import * as database from "@/lib/db";
import {
  blank,
  day,
  change,
  deep,
  stats,
  score,
  csv,
  fmt,
  type Token,
} from "@/lib/desk/model";
import { input } from "@/lib/desk/manual";
import { invalidate } from "@/lib/desk/read";
import { GET as list } from "@/app/api/desk/locked/route";
import { GET as inspect } from "@/app/api/desk/token/[mint]/route";
import { POST, GET } from "@/app/api/desk/manual/[mint]/route";
import { selectPairs } from "@/app/desk/useLiveDexPrices";

afterEach(() => {
  invalidate();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("uses IST, explicit unknowns and independent review scoring", () => {
  expect(day(Date.parse("2026-12-12T18:30Z"))).toBe("2026-12-13");
  expect([null, 0, 1, 2, 3, 10].map(deep)).toEqual([null, 0, 25, 50, 100, 100]);

  expect(change(20, 0)).toBeNull();
  expect(fmt(null)).toContain("fallback");
  expect(
    input.safeParse({ ...blank, editor: "Test", manual: 0, reason: " " })
      .success,
  ).toBe(false);
  expect(
    input.safeParse({ ...blank, editor: "Test", manual: 101, reason: "x" })
      .success,
  ).toBe(false);
});
it("selects only matching Solana base mints by liquidity", () => {
  const p = {
    chainId: "solana",
    baseToken: { address: "A" },
    priceUsd: "1",
    liquidity: { usd: 20 },
  };
  expect(
    selectPairs(
      [
        p,
        { ...p, liquidity: { usd: 10 } },
        { ...p, chainId: "eth", liquidity: { usd: 30 } },
        { ...p, baseToken: { address: "B" } },
      ],
      ["A"],
    ),
  ).toEqual(new Map([["A", p]]));
});
it("uses actual lock membership, returns retained captures, keeps edits private and rejects stale revisions", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    await applyMigrations(db);
    vi.spyOn(database, "getDb").mockResolvedValue(db);
    const mint = "A".repeat(36),
      other = "C".repeat(36);
    await client.exec(`
 insert into tokens(mint,symbol,confidence,last_mcap_usd,price_at) values ('${mint}','L',60,40000,now()-interval '2 minutes'),('${other}','U',99,70000,now());
 insert into conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,cur_mcap_usd,first_entry_mcap_usd) values ('${mint}',now()-interval '1 day',85,30000,80000,20000);
 insert into capture_snapshots(mint,kind,completed_at,fields) select '${mint}','trigger',now()-i*interval '1 minute','{"mcap_usd":{"v":24000}}' from generate_series(1,45) i;
 insert into wallets(address) values ('test');
 insert into raw_events(signature,wallet,mint,side,block_time,err,sol_delta) values ('s','test','${mint}','buy',now(),false,-1.25);
 insert into token_score_history(mint,source,confidence) values ('${mint}','rank',60);`);
    const url = "https://localhost/api/desk/locked";
    const request = new Request(url),
      ctx = { params: Promise.resolve({ mint }) },
      bad = { params: Promise.resolve({ mint: other }) };
    const spy = vi.spyOn(db, "execute");
    const providerFetch=vi.fn(async()=>{throw Error("unexpected outbound provider on public Desk");});vi.stubGlobal("fetch",providerFetch);
    const [res, duplicate] = await Promise.all([list(request), list(request)]);
    expect(spy.mock.calls.length).toBe(2);
    expect(duplicate.status).toBe(200);
    const rows: Token[] = (await res.json()).items;
    expect(rows.map((x) => x.mint)).toEqual([mint]);
    const r = score(rows[0]);
    expect(r.gain).toBe(100);
    expect(r).toMatchObject({
      tokenScore: null,
      auto: 60,
      lockScore: 85,
      delta: -25,
    });
    expect(stats([r, { ...r, gain: -20 }, { ...r, gain: null }])).toMatchObject(
      { win: 50, median: 40, priced: 2 },
    );
    expect(csv([r])).toContain(mint);
    expect((await list(new Request(url + "?limit=500"))).status).toBe(400);
    expect((await inspect(request, bad)).status).toBe(404);
    const d = await (await inspect(request, ctx)).json();
    expect(d.social).toEqual([]);
    expect(d.ownership).toMatchObject({holders:null,primaryPool:null,primaryLpLockPct:null});
    expect(providerFetch).not.toHaveBeenCalled();
    await client.exec(`
    insert into social_reports(mint,fetched_at,heat,subscores,counts,sources)
    select '${mint}',now()-i*interval '1 hour',1,'{}','{}','[{"source":"X search (mint)","state":"ok"}]' from generate_series(1,26) i;
    insert into social_posts(report_id,platform,post_id,url,author,text,class,ticker_only)
    select id,'x','1','https://x.com/test/status/1','@test','${mint}','good',false from social_reports where fetched_at>now()-interval '2 hours';
    insert into social_posts(report_id,platform,post_id,url,author,text,class,ticker_only)
    select id,'x','2','https://x.com.evil/status/2','test','ticker','shill',true from social_reports;
    `);
    const saved = (await (await inspect(request, ctx)).json()).social;
    expect(providerFetch).not.toHaveBeenCalled();
    expect(saved).toMatchObject([
      {
        pre: false,
        searched: true,
        exact: 1,
        ticker: 1,
        authors: 1,
        links: ["https://x.com/i/web/status/1"],
      },
      { pre: true, exact: 0, links: [] },
    ]);
    expect(d.snapshots).toHaveLength(45);
    expect(d.scope).toMatchObject({captures:{n:45,cap:200,capped:false},tradeReceipts:{n:1,cap:5000,capped:false}});
    expect(d.changes.map((v: { value: number }) => v.value)).toEqual([85, 60]);
    expect(d.flow[0].buySOL).toBe(1.25);
    const lines = Object.values(d.thesis).flat() as { text: string }[];
    expect(lines.every((x) => /\d/.test(x.text))).toBe(true);
    expect(
      lines
        .map((x) => x.text)
        .join(" ")
        .split(/\s+/).length,
    ).toBeLessThan(150);
    vi.stubEnv("KEEL_WRITE_PASSCODE", "local-test");
    const auth = () =>
      new Request(url, {
        method: "POST",
        headers: { "x-keel-passcode": "local-test" },
        body: JSON.stringify({
          ...blank,
          manual: 50,
          editor: "Operator",
          reason: "private rationale",
        }),
      });
    expect((await POST(request, ctx)).status).toBe(401);
    expect((await POST(auth(), bad)).status).toBe(404);
    expect((await POST(auth(), ctx)).status).toBe(200);
    expect((await POST(auth(), ctx)).status).toBe(409);
    expect((await GET(request, ctx)).status).toBe(401);
    expect((await (await GET(auth(), ctx)).json()).reason).toBe(
      "private rationale",
    );
    expect((await (await GET(auth(), ctx)).json()).history[0].reason).toBe(
      "private rationale",
    );
    await client.exec(
      `update tokens set price_at=now(),score=73,score_breakdown='{"total":73}'`,
    );
    await recordEvidence(db);
    await recordEvidence(db);
    expect(
      (await client.query("select * from desk_evidence")).rows,
    ).toHaveLength(1);
    expect(
      (await client.query("select token_score,confidence from desk_evidence"))
        .rows[0],
    ).toMatchObject({ token_score: 73, confidence: 60 });
    const date = dateKey(Date.now() - 86400000);
    expect((await daily(db, date, Date.now()))[0].result).toBe("Excluded");
    await client.exec(
      "update raw_events set block_time=now()-interval '25 hours'; update token_score_history set observed_at=now()-interval '22 hours 1 minute',mcap_usd=35000",
    );
    expect((await daily(db, date, Date.now()))[0]).toMatchObject({
      base: 35000,
      result: "Sparse",
    });
    await client.exec(`insert into keel_deepnets_reviews(mint,status,wallet_supply_pct,safe_liquidity,note) values ('${mint}','risky',5,true,'private dn note');
    insert into fomo_cache(mint,body) values ('thesis2:${mint}','{"v":2,"preLock":{"fetched":0,"more":false},"items":[]}');`);
    invalidate();
    const after = await (await list(request)).json();
    expect(score(after.items[0]).deepnets).toBe(76);
    expect(after.items[0].fomo).toMatchObject({
      posts: 0,
      source: "cache",
      capped: false,
    });
    expect(JSON.stringify(after)).not.toContain("private dn note");
    expect(after.items[0].review.manual).toBe(50);
    expect(after.items[0].tokenScore).toBe(73);
    await client.exec(
      `update tokens set score=0,score_breakdown='{"total":0,"base":0}',score_pending=null,last_liq_usd=50000,last_vol_h1=200000,last_vol_m5=10000`,
    );
    await syncTokenLifecycle(db, mint);
    const state = (
      await client.query(
        "select score,score_breakdown,score_pending from tokens where mint='" +
          mint +
          "'",
      )
    ).rows[0];
    expect(state).toMatchObject({
      score: 0,
      score_breakdown: { total: 0, base: 0 },
      score_pending: expect.any(Number),
    });
    expect(JSON.stringify(after)).not.toContain("private rationale");
  } finally {
    await client.close();
  }
});


it("bounds exact-mint Desk retained histories, trade and social samples without provider calls",async()=>{
 const pg=new PGlite();try{const db=drizzle(pg,{schema});await applyMigrations(db);vi.spyOn(database,"getDb").mockResolvedValue(db);
 const mint="D".repeat(36),decoy="E".repeat(36);
 await pg.exec(`insert into tokens(mint,symbol,confidence,last_mcap_usd,price_at) values ('${mint}','D',85,25000,now()),('${decoy}','E',90,90000,now());
 insert into conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd) values ('${mint}',now()-interval '2 hours',85,20000),('${decoy}',now()-interval '2 hours',90,50000);
 insert into capture_snapshots(mint,kind,completed_at,fields) select '${mint}','trigger',now()-i*interval '1 second','{"mcap_usd":{"v":24000}}' from generate_series(1,201) i;
 insert into capture_snapshots(mint,kind,completed_at,fields) values ('${mint}','trigger',now()+interval '1 day','{}'),('${decoy}','trigger',now(),'{}');
 insert into token_score_history(mint,source,observed_at,mcap_usd,confidence) select '${mint}','rank',now()-i*interval '1 second',24000,82 from generate_series(1,801) i;
 insert into wallets(address) values ('fixture');
 insert into raw_events(signature,wallet,mint,side,block_time,ingested_at,err,sol_delta) select 'sg'||i,'fixture','${mint}','buy',now()-i*interval '1 second',now(),false,-1 from generate_series(1,5001)i;
 insert into raw_events(signature,wallet,mint,side,block_time,ingested_at,err,sol_delta) values ('future','fixture','${mint}','buy',now()+interval '1 day',now(),false,-100),('lateclock','fixture','${mint}','buy',now()-interval '1 second',now()-interval '2 seconds',false,-100),('decoy','fixture','${decoy}','buy',now(),now(),false,-100);
 insert into social_reports(mint,fetched_at,heat,subscores,counts,sources) values ('${mint}',now(),1,'{}','{}','[{"source":"X search (mint)","state":"ok"}]');
 insert into social_posts(report_id,platform,post_id,author,text,class,ticker_only) select r.id,'x','x'||i,'fixture','${mint}','good',false from social_reports r cross join generate_series(1,201)i where r.mint='${mint}';`);
 const provider=vi.fn(async()=>{throw Error("unexpected provider");});vi.stubGlobal("fetch",provider);
 const execute=vi.spyOn(db,"execute");const req=new Request("https://fixture.invalid/api/desk/token/"+mint);const response=await inspect(req,{params:Promise.resolve({mint})});expect(response.status).toBe(200);const d=await response.json();
 expect(d.t.mint).toBe(mint);expect(d.scope).toMatchObject({captures:{n:200,cap:200,capped:true},history:{n:800,cap:800,capped:true},tradeReceipts:{n:5000,cap:5000,capped:true}});
 expect(d.snapshots).toHaveLength(200);expect(d.series).toHaveLength(800);expect(d.t.tracked+d.pre).toBe(5000);expect(d.social[0]).toMatchObject({sampleN:200,capped:true,exact:200});expect(d.flow.reduce((n:number,f:{buySOL:number})=>n+f.buySOL,0)).toBe(d.t.tracked);expect(provider).not.toHaveBeenCalled();
 const {PgDialect}=await import("drizzle-orm/pg-core");const dialect=new PgDialect();const first=dialect.sqlToQuery(execute.mock.calls[0][0] as import("drizzle-orm").SQL);expect(first.sql).toMatch(/where c\.mint=\$\d+[\s\S]*limit 1/i);expect(first.params).toContain(mint);
 }finally{await pg.close();}
},120000);
