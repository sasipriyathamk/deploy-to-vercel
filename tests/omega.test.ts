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
  intel: 3,
  smartOverlap: 0,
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
    coverage: 100,
    state: "Watch",
    mentions: 1,
    rankAt: null,
  });
  const stalePrice = omega({ ...base, priceAt: now - 1300000 });
  expect(stalePrice.score).not.toBeNull();
  expect(stalePrice.factors.find((f) => f.name === "Distance from discovery")).toMatchObject({ points: 5, tag: "fallback" });
  expect(omega({ ...base, first: null }).score).not.toBeNull();
});
it("counts distinct enabled buyers, excludes failed or future trades and redacts notes", async () => {
  const c = new PGlite();
  try {
    const db = drizzle(c, { schema });
    await applyMigrations(db);
    await c.exec(`insert into wallets(address,enabled) values('w',true),('off',false);
 insert into tokens(mint,symbol,first_seen_at,first_seen_mcap_usd,last_mcap_usd,price_at,last_checked_at,confidence,last_liq_usd)
 values ('mint','SAMPLE',now(),30000,45000,now(),now(),83,11000),('other','OTHER',now(),30000,45000,now(),now(),83,11000);
 insert into conf80_locks(mint,symbol,locked_at,entry_confidence) values ('mint','SAMPLE',now(),80);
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
    });
    await c.exec(
      "insert into capture_snapshots(mint,kind,due_at,completed_at,status,fields) values ('mint','trigger',now(),now(),'complete','{\"mcap_usd\":{\"v\":300000}}')",
    );
    const latest = (await loadOmega(db, "mint")).items[0];
    expect(latest).toMatchObject({ ratio: 10, state: "Risk" });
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
}, 30000);

const none = { ...base, review: null, safe: null, reviewAt: null, mentions: {}, ranks: [] };
const pts = (e: Evidence, name: string) => omega(e).factors.find((f) => f.name === name)?.points ?? null;
it("defaults Deepnets from Intel wallet count when there is no review", () => {
  expect(pts({ ...none, intel: 3 }, "Deepnets")).toBe(10);
  expect(pts({ ...none, intel: 5 }, "Deepnets")).toBe(10);
  expect(pts({ ...none, intel: 2 }, "Deepnets")).toBe(5);
  expect(pts({ ...none, intel: 1 }, "Deepnets")).toBe(5);
});
it("defaults public research from Keel confidence when no search exists", () => {
  expect(pts({ ...none, confidence: 90 }, "Public research")).toBe(3);
  expect(pts({ ...none, confidence: 87 }, "Public research")).toBe(2.25);
  expect(pts({ ...none, confidence: 84 }, "Public research")).toBe(1.5);
});
it("defaults never unlock Priority", () => {
  expect(omega({ ...none, intel: 3, confidence: 95 }).state).not.toBe("Priority");
});

it("every missing input gets a tagged fallback so nothing stays pending", () => {
  const bare = omega({
    ...none, intel: 1, buyers: 1, recent: 1, mc: null, first: null, priceAt: null, liquidity: null, liquidityAt: null,
    confidence: null, confidenceAt: null, authors: null, authorsAt: null,
  });
  expect(bare.score).not.toBeNull();
  expect(bare.state).not.toBe("Pending");
  const tags = Object.fromEntries(bare.factors.map((f) => [f.name, f.tag]));
  expect(tags).toMatchObject({
    "Keel confidence": "fallback", "Buyer quality": "proxy", "Distance from discovery": "fallback",
    Liquidity: "est", Deepnets: "fallback", "Public research": "fallback", "FOMO authors": "fallback",
  });
  expect(bare.realCoverage).toBeLessThan(bare.coverage);
});
it("uses bonding-curve SOL when there is no pool liquidity, and never blocks on it", () => {
  const r = omega({ ...none, liquidity: null, liquidityAt: null, curveLiq: 4000, curveLiqAt: now, mc: 36000 });
  expect(r.factors.find((f) => f.name === "Liquidity")).toMatchObject({ tag: "curve", points: 11 > 10 ? 10 : 11 });
  expect(r.state).not.toBe("Blocked");
});
