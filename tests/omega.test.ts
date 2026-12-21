import { it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { loadOmega } from "@/lib/omega/read";
import { omega, type Evidence } from "@/lib/omega/score";
const now = Date.now(),
  iso = new Date(now).toISOString();
const rank = {
  at: now,
  holders: 300,
  smart: 30,
  buy: 0.65,
  swaps: 120,
  bots: 0.03,
  bundlers: 0.02,
  top10: 0.1,
};
const post = {
  title: "post",
  url: "https://www.reddit.com/a",
  author: null,
  firstSeenAt: iso,
  publishedAt: iso,
  confirmed: true,
};
const base: Evidence = {
  now,
  first: 30000,
  mc: 36000,
  priceAt: now,
  liquidity: 8000,
  liquidityAt: now,
  confidence: 100,
  confidenceAt: now,
  buyers: 3,
  curveLiq: null,
  curveLiqAt: null,
  recent: 3,
  sellers: 0,
  ranks: [rank, { ...rank, at: now - 1800000, holders: 150, smart: 15 }],
  review: "clean",
  safe: true,
  supply: null,
  reviewAt: now,
  authors: 2,
  authorsAt: now,
  mentions: {
    reddit: {
      checkedAt: iso,
      items: [
        post,
        { ...post, url: post.url + "b" },
        { ...post, url: post.url + "c" },
      ],
    },
  },
};
it("accounts for the entire budget", () =>
  expect(omega(base)).toMatchObject({
    coverage: 100,
    score: 100,
    state: "Priority",
  }));
it("blocks unsafe reviews and caps extended entries even with strong participation", () => {
  expect(omega({ ...base, safe: false })).toMatchObject({
    score: 29,
    state: "Blocked",
  });
  expect(omega({ ...base, mc: 300000 })).toMatchObject({
    score: 59,
    state: "Risk",
  });
});
it("excludes stale or future readings, aliases and duplicate URLs", () => {
  const r = omega({
    ...base,
    reviewAt: now - 90000000,
    ranks: [{ ...rank, at: now + 1 }],
    mentions: {
      reddit: {
        checkedAt: iso,
        items: [post, post, { ...post, url: post.url + "b", confirmed: false }],
      },
    },
  });
  expect(r).toMatchObject({
    coverage: 60,
    state: "Watch",
    mentions: 1,
    rankAt: null,
  });
  const stalePrice = omega({ ...base, priceAt: now - 1300000 });
  expect(stalePrice.score).toBeNull();
  expect(stalePrice.factors.find((f) => f.name === "Distance from discovery")).toMatchObject({ points: null, tag: "missing" });
  expect(omega({ ...base, first: null }).score).toBeNull();
});
it("counts distinct enabled buyers, excludes failed or future trades and redacts notes", async () => {
  const c = new PGlite();
  try {
    const db = drizzle(c, { schema });
    await applyMigrations(db);
    await c.exec(`insert into wallets(address,enabled) values('w',true),('off',false);
 insert into tokens(mint,symbol,first_seen_at,first_seen_mcap_usd,last_mcap_usd,price_at,last_checked_at,confidence,last_liq_usd)
 values ('mint','SAMPLE',now(),30000,45000,now(),now(),83,11000),('other','OTHER',now(),30000,45000,now(),now(),83,11000);
 insert into conf80_locks(mint,symbol,locked_at,entry_confidence,entry_mcap_usd) values ('mint','SAMPLE',now()-interval '1 minute',80,22500);
 insert into raw_events(signature,wallet,mint,side,block_time,err) values
 ('a','w','mint','buy',now(),false),('b','w','mint','buy',now(),false),('c','off','mint','buy',now(),false),
 ('d','w','mint','sell',now(),true),('e','w','mint','sell',now()+interval '1 hour',false),('f','w','other','buy',now(),false);
 insert into keel_deepnets_reviews(mint,status,note) values ('mint','clean','private note');`);
    const result = await loadOmega(db);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      buyers: 1,
      recent: 1,
      sellers: 0,
      review: "clean",
      ratio: 1.5,
      lockMc: 22500,
      lockRatio: 2,
    });
    await c.exec(
      "insert into capture_snapshots(mint,kind,due_at,completed_at,status,fields) values ('mint','trigger',now(),now(),'complete','{\"mcap_usd\":{\"v\":300000}}')",
    );
    const latest = (await loadOmega(db, "mint")).items[0];
    expect(latest).toMatchObject({ ratio: 10, state: "Risk", lockMc: 22500 });
    expect(latest.path[0].mc).toBe(300000);
    expect(JSON.stringify(result)).not.toContain("private note");
    expect((await loadOmega(db, "missing")).items).toHaveLength(0);
    await c.exec("update wallets set enabled=false where address='w'");
    // Locked token stays on the board with a filled score even when no enabled wallet buys it; unlocked tokens never appear.
    const after = (await loadOmega(db)).items;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ mint: "mint", buyers: 0 });
    expect(after[0].score).not.toBeNull();
  } finally {
    await c.close();
  }
}, 120_000);

const none = { ...base, review: null, safe: null, reviewAt: null, mentions: {}, ranks: [] };
const pts = (e: Evidence, name: string) => omega(e).factors.find((f) => f.name === name)?.points ?? null;
it("never substitutes demand or confidence for missing research", () => {
  for (const confidence of [94, 95, 96]) {
    const e = { ...none, confidence, authors: null };
    for (const key of ["Deepnets", "Buyer quality", "Public research", "FOMO authors"]) {
      expect(pts(e, key)).toBeNull();
    }
    expect(omega(e)).toMatchObject({state: "Watch", realCoverage: 55, score: 54});
  }
});
it("distinguishes checked zero results from missing evidence", () => {
  const checked = {...none, authors: 0, mentions: {reddit: {checkedAt: iso, items: []}}};
  expect(omega(checked)).toMatchObject({mentions: 0, authors: 0, realCoverage: 60});
  expect(pts(checked, "Public research")).toBe(0);
  expect(pts(checked, "FOMO authors")).toBe(0);
});
it("leaves limited evidence pending while retaining block flags", () => {
  const partial = {...none, confidence: null, authors: null};
  expect(omega(partial)).toMatchObject({state: "Pending", score: null, realCoverage: 40});
  expect(omega({...partial, safe: false})).toMatchObject({state: "Blocked", score: null, cap: 29});
});
it("uses bonding-curve SOL when there is no pool liquidity, and never blocks on it", () => {
  const r = omega({ ...none, liquidity: null, liquidityAt: null, curveLiq: 4000, curveLiqAt: now, mc: 36000 });
  expect(r.factors.find((f) => f.name === "Liquidity")).toMatchObject({ tag: "curve", points: 10 });
  expect(r.state).not.toBe("Blocked");
});

it("binds multiple due curve mints as one JSON parameter and excludes fresh rows",async()=>{
  const {dueCurveMints}=await import("@/lib/omega/refresh");
  const client=new PGlite();
  try{
    await client.exec("CREATE TABLE tokens(mint text PRIMARY KEY); CREATE TABLE omega_curve_liq(mint text PRIMARY KEY, at timestamptz); INSERT INTO tokens VALUES ('a'),('b'),('c'); INSERT INTO omega_curve_liq VALUES ('b',now()),('c',now()-interval '30 minutes');");
    const db=drizzle(client,{schema});
    expect([...await dueCurveMints(db,["a","b","c","missing"])].sort()).toEqual(["a","c"]);
    expect(await dueCurveMints(db,[])).toEqual(new Set());
  }finally{await client.close();}
},30000);
