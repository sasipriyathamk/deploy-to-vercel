import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { backfillOrphanMints, insertRawEvent, insertTokenIfNew, rescueStuckSeenTokens } from "@/lib/db/repo";
import { asRows } from "@/lib/db/rows";
import * as schema from "@/lib/db/schema";
import { holdIfSniperOnly, onTradeForHeld, promoteHeld, runSniperHoldStep, RETIRED_RELEASE_BATCH, RETIRED_OPEN_QUEUE_HIGH_WATER } from "@/lib/sniper-hold";
import { stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";
import { emptySnapshot } from "@/lib/market";
import { refreshMultiIntel } from "@/lib/multi-intel";

const SEED = "STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk";
const MAIN = "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
let n = 0;

async function openDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await applyMigrations(db);
  await db.execute(sql`INSERT INTO wallets (address, label, enabled) VALUES (${MAIN}, 'Main', true) ON CONFLICT (address) DO UPDATE SET enabled = true`);
  await db.execute(sql`UPDATE wallets SET enabled = true WHERE address = ${SEED}`);
  return { client, db };
}
async function buy(db: any, wallet: string, mint: string) {
  n += 1;
  await insertRawEvent(db, { signature: `sig-${n}`, slot: n, blockTime: new Date(), err: false, programs: [], source: null, wallet, mint, side: "buy", solDelta: -0.5, tokenDelta: 10, decimals: 6, venue: { venue: "pump.amm", graduated: false }, raw: {} } as any);
}
async function held(db: any, mint: string) {
  return asRows<any>(await db.execute(sql`SELECT sniper_hold, status, sniper_promote_reason FROM tokens WHERE mint = ${mint}`))[0];
}
async function jobs(db: any, mint: string) {
  return asRows<any>(await db.execute(sql`SELECT type FROM pipeline_jobs WHERE payload->>'mint' = ${mint}`)).map((r) => r.type);
}
const M = (c: string) => (c.repeat(40)).slice(0, 40);

describe("explicit rollback: sniper hold lane enabled", () => {
  beforeEach(() => vi.stubEnv("KEEL_SNIPER_HOLD_ENABLED", "1"));
  afterEach(() => vi.unstubAllEnvs());
  it("holds a Seed sniper-only token and keeps it out of rescue", async () => {
    const { db } = await openDb();
    const mint = M("A");
    await buy(db, SEED, mint);
    expect(await backfillOrphanMints(db, 10)).toBe(1);
    expect((await held(db, mint)).sniper_hold).toBe(true);
    expect(await jobs(db, mint)).not.toContain("enrich_t0");
    expect(await rescueStuckSeenTokens(db, 40)).toBe(0);
  });

  it("does not hold a token a top-20 wallet pushed first", async () => {
    const { db } = await openDb();
    const mint = M("B");
    await buy(db, MAIN, mint);
    await backfillOrphanMints(db, 10);
    expect((await held(db, mint)).sniper_hold).toBe(false);
    expect(await jobs(db, mint)).toContain("enrich_t0");
    await buy(db, SEED, mint);
    expect(await onTradeForHeld(db, mint, SEED, "buy")).toBe(false);
    expect((await held(db, mint)).sniper_hold).toBe(false);
  });

  it("promotes when a top-20 wallet buys a held token", async () => {
    const { db } = await openDb();
    const mint = M("C");
    await buy(db, SEED, mint);
    await backfillOrphanMints(db, 10);
    expect(await onTradeForHeld(db, mint, SEED, "buy")).toBe(true);
    await buy(db, MAIN, mint);
    expect(await onTradeForHeld(db, mint, MAIN, "buy")).toBe(false);
    const h = await held(db, mint);
    expect(h.sniper_hold).toBe(false);
    expect(h.sniper_promote_reason).toBe("wallet");
    expect(await jobs(db, mint)).toContain("enrich_t0");
  });

  it("promotes held tokens by wallet sweep and leaves existing tokens alone", async () => {
    const { db } = await openDb();
    const mint = M("D");
    await buy(db, SEED, mint);
    await backfillOrphanMints(db, 10);
    const old = M("E");
    await insertTokenIfNew(db, { mint: old, status: "watching", score: 70 });
    await buy(db, MAIN, mint);
    const r = await runSniperHoldStep(db, Date.now() - 1);
    expect(r.promotedWallet).toBe(1);
    expect((await held(db, mint)).sniper_hold).toBe(false);
    expect((await held(db, old)).sniper_hold).toBe(false);
    expect((await held(db, old)).status).toBe("watching");
  });

  it("does not count Seed sniper toward the Multi Intel wallet count", async () => {
    const { db } = await openDb();
    const mint = M("F");
    const OTHER = "BmqMU1i8wnWW3qZQybYiGjWHzHoJWYVnULX8xGkvR19W";
    await db.execute(sql`INSERT INTO wallets (address, label, enabled) VALUES (${OTHER}, 'vsm', true) ON CONFLICT (address) DO UPDATE SET enabled = true`);
    await buy(db, SEED, mint);
    await buy(db, MAIN, mint);
    await refreshMultiIntel(db);
    let c = asRows<any>(await db.execute(sql`SELECT wallet_count FROM multi_intel WHERE mint = ${mint}`))[0];
    expect(c).toBeUndefined();
    await buy(db, OTHER, mint);
    await refreshMultiIntel(db);
    c = asRows<any>(await db.execute(sql`SELECT wallet_count FROM multi_intel WHERE mint = ${mint}`))[0];
    expect(Number(c.wallet_count)).toBe(2);
  });

  it("promotes a held token whose market cap reaches $11K", async () => {
    const { db } = await openDb();
    const mint = M("G");
    const low = M("H");
    for (const m of [mint, low]) {
      await buy(db, SEED, m);
    }
    await backfillOrphanMints(db, 10);
    const quote = (m: string, mc: number) => stampSnapshotReceipt({...emptySnapshot("dexscreener"),baseMint:m,poolAddress:"fixture-pool",capOrigin:"dexscreener.marketCap",mcapUsd:mc,priceUsd:mc/1e9,liqUsd:9000,volH1:1000,pairCount:1},m,"pool",Date.now()-1000);
    await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES (${"dex:" + mint}, ${JSON.stringify(quote(mint,12500))}::jsonb, now())`);
    await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES (${"dex:" + low}, ${JSON.stringify(quote(low,6000))}::jsonb, now())`);
    const r = await runSniperHoldStep(db);
    expect(r.promotedMcap).toBe(1);
    expect((await held(db, mint)).sniper_promote_reason).toBe("mcap");
    expect((await held(db, low)).sniper_hold).toBe(true);
  });
});

describe("owner retires hold lane (default)", () => {
  beforeEach(() => vi.stubEnv("KEEL_SNIPER_HOLD_ENABLED", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("sniper-only fresh discovery enters ordinary enrich_t0 queue without waiting", async () => {
    const {db,client}=await openDb();
    try {
      const mint=M("J");
      await buy(db,SEED,mint);
      expect(await backfillOrphanMints(db,10)).toBe(1);
      expect(await holdIfSniperOnly(db,mint,SEED)).toBe(false);
      expect((await held(db,mint)).sniper_hold).toBe(false);
      expect((await held(db,mint)).status).toBe("seen");
      expect(await jobs(db,mint)).toEqual(["enrich_t0"]);
      expect(await backfillOrphanMints(db,10)).toBe(0);
      expect(await onTradeForHeld(db,mint,SEED,"buy")).toBe(false);
      expect(await jobs(db,mint)).toEqual(["enrich_t0"]);
    } finally {await client.close();}
  });

  it("bounded release preserves existing metadata, open jobs, low MC and first-seen provenance", async ()=>{
    const {db,client}=await openDb();
    try {
      // Keep a historical snapshot of the fields the owner did not authorize modifying.
      await db.execute(sql`INSERT INTO tokens(mint,status,score,first_seen_at,sniper_hold,sniper_hold_at,sniper_hold_checked_at,sniper_hold_mcap_usd,sniper_wallet)
        SELECT 'held-'||i,'seen',50,'2026-12-25'::timestamptz,true,'2026-12-26'::timestamptz,'2026-12-27'::timestamptz,1000,${SEED}
        FROM generate_series(1,${RETIRED_RELEASE_BATCH+2}) i`);
      await db.execute(sql`UPDATE tokens SET first_seen_at=now()-interval '1 hour',sniper_hold_at=now()-interval '1 hour' WHERE mint='held-9'`);
      await db.execute(sql`INSERT INTO pipeline_jobs(type,payload,status) VALUES ('enrich_t0','{"mint":"held-1"}','running')`);
      const before=asRows(await db.execute(sql`SELECT mint,status,score,first_seen_at,sniper_hold_at,sniper_hold_checked_at,sniper_hold_mcap_usd,sniper_wallet FROM tokens ORDER BY mint`));
      const market=vi.fn();vi.stubGlobal("fetch",market);
      try {
        const first=await runSniperHoldStep(db,Date.now()+15000);
        expect(first.promotedRetired).toBe(RETIRED_RELEASE_BATCH);
        expect(first.held).toBe(2);
        expect((await held(db,"held-9")).sniper_hold).toBe(false); // recent slice wins over old backlog
        expect(first.checked).toBe(0);
        expect(market).not.toHaveBeenCalled();
        expect(await jobs(db,"held-1")).toEqual(["enrich_t0"]);
        const second=await runSniperHoldStep(db);
        expect(second.promotedRetired).toBe(2);
        expect(second.held).toBe(0);
        expect((await runSniperHoldStep(db)).promotedRetired).toBe(0);
        const after=asRows(await db.execute(sql`SELECT mint,status,score,first_seen_at,sniper_hold_at,sniper_hold_checked_at,sniper_hold_mcap_usd,sniper_wallet FROM tokens ORDER BY mint`));
        expect(after).toEqual(before);
        const promoted=asRows(await db.execute(sql`SELECT mint FROM tokens WHERE NOT sniper_hold AND sniper_promote_reason='owner_hold_retired' AND sniper_promoted_at IS NOT NULL`));
        expect(promoted).toHaveLength(RETIRED_RELEASE_BATCH+2);
        expect(asRows(await db.execute(sql`SELECT id FROM pipeline_jobs WHERE type='enrich_t0'`))).toHaveLength(RETIRED_RELEASE_BATCH+2);
      } finally {vi.unstubAllGlobals();}
    } finally {await client.close();}
  });

  it("a held replay releases without requiring buy, wallet, cap or confirmation, and queues once", async ()=>{
    const {db,client}=await openDb();
    try {
      const mint=M("K");
      await insertTokenIfNew(db,{mint,status:"seen",score:50});
      await db.execute(sql`UPDATE tokens SET sniper_hold=true,sniper_hold_at=now() WHERE mint=${mint}`);
      expect(await onTradeForHeld(db,mint,null,"sell")).toBe(false);
      expect((await held(db,mint)).sniper_promote_reason).toBe("owner_hold_retired");
      expect(await onTradeForHeld(db,mint,SEED,"buy")).toBe(false);
      expect(await jobs(db,mint)).toEqual(["enrich_t0"]);
    } finally {await client.close();}
  });

  it("historical release honors open queue headroom but fresh discovery is unconditional",async()=>{
    const {db,client}=await openDb();
    try {
      const old=M("N"),fresh=M("P");
      await insertTokenIfNew(db,{mint:old,status:"seen",score:50});
      await db.execute(sql`UPDATE tokens SET sniper_hold=true,sniper_hold_at=now() WHERE mint=${old}`);
      await db.execute(sql`INSERT INTO pipeline_jobs(type,payload,status)
        SELECT 'parse_rpc',jsonb_build_object('signature','fixture-'||i),'pending'
        FROM generate_series(1,${RETIRED_OPEN_QUEUE_HIGH_WATER}) i`);
      expect((await runSniperHoldStep(db)).promotedRetired).toBe(0);
      expect((await held(db,old)).sniper_hold).toBe(true);
      await buy(db,SEED,fresh);
      expect(await backfillOrphanMints(db,10)).toBe(1);
      expect((await held(db,fresh)).sniper_hold).toBe(false);
      expect(await jobs(db,fresh)).toEqual(["enrich_t0"]);
      await db.execute(sql`UPDATE pipeline_jobs SET status='done' WHERE type='parse_rpc'`);
      expect((await runSniperHoldStep(db)).promotedRetired).toBe(1);
    } finally {await client.close();}
  });

  it("failed queue insert rolls back hold release; retry completes safely",async()=>{
    const {db,client}=await openDb();
    try {
      const mint=M("L");
      await insertTokenIfNew(db,{mint,status:"seen",score:50});
      await db.execute(sql`UPDATE tokens SET sniper_hold=true,sniper_hold_at=now() WHERE mint=${mint}`);
      await db.execute(sql`ALTER TABLE pipeline_jobs ADD CONSTRAINT fixture_block_enrich CHECK(type <> 'enrich_t0')`);
      await expect(runSniperHoldStep(db)).rejects.toThrow();
      expect((await held(db,mint)).sniper_hold).toBe(true);
      expect(await jobs(db,mint)).toEqual([]);
      await db.execute(sql`ALTER TABLE pipeline_jobs DROP CONSTRAINT fixture_block_enrich`);
      expect((await runSniperHoldStep(db)).promotedRetired).toBe(1);
      expect((await held(db,mint)).sniper_hold).toBe(false);
      expect(await jobs(db,mint)).toEqual(["enrich_t0"]);
    } finally {await client.close();}
  });
});

describe("rank priority under congestion",()=>{
 beforeEach(()=>vi.stubEnv("KEEL_SNIPER_HOLD_ENABLED",""));
 afterEach(()=>vi.unstubAllEnvs());
 it("releases only fresh qualifying latest rank in reserved slots despite saturated parse queue",async()=>{
 const {db,client}=await openDb();
 try{
 await db.execute(sql`INSERT INTO tokens(mint,status,score,first_seen_at,sniper_hold,sniper_hold_at)
 SELECT 'priority-'||i,'seen',50,now()-interval '4 days',true,now()-interval '4 days' FROM generate_series(1,9) i`);
 await db.execute(sql`INSERT INTO pipeline_jobs(type,payload,status) SELECT 'parse_rpc',jsonb_build_object('signature','busy-'||i),'pending' FROM generate_series(1,610) i`);
 await db.execute(sql`INSERT INTO token_score_history(mint,source,observed_at,mcap_usd,liq_usd) SELECT 'priority-'||i,'rank',now()-interval '5 minutes',12000,9500 FROM generate_series(1,7) i`);
 await db.execute(sql`INSERT INTO token_score_history(mint,source,observed_at,mcap_usd,liq_usd) VALUES ('priority-7','rank',now()-interval '1 minute',6000,9500),('priority-8','rank',now()-interval '20 minutes',20000,12000),('priority-9','rank',now()-interval '1 minute',20000,1000)`);
 const r=await runSniperHoldStep(db);expect(r.promotedRetired).toBe(6);expect(r.held).toBe(3);
 expect(asRows(await db.execute(sql`SELECT mint FROM tokens WHERE sniper_promote_reason='owner_hold_retired_rank' ORDER BY mint`)).map((x:any)=>x.mint)).toEqual([1,2,3,4,5,6].map(i=>'priority-'+i));
 expect(asRows(await db.execute(sql`SELECT id FROM pipeline_jobs WHERE type='enrich_t0' AND payload->>'origin'='retired_rank'`))).toHaveLength(6);
 expect((await runSniperHoldStep(db)).promotedRetired).toBe(0);
 }finally{await client.close()}
 });
 it("keeps the reserved lane closed when enrichment itself is congested",async()=>{
 const {db,client}=await openDb();try{
 await db.execute(sql`INSERT INTO tokens(mint,status,score,sniper_hold,sniper_hold_at) VALUES ('hot','seen',50,true,now())`);
 await db.execute(sql`INSERT INTO token_score_history(mint,source,observed_at,mcap_usd,liq_usd) VALUES ('hot','rank',now(),25000,10000)`);
 await db.execute(sql`INSERT INTO pipeline_jobs(type,payload,status) SELECT 'parse_rpc',jsonb_build_object('signature','busy-'||i),'pending' FROM generate_series(1,610) i`);
 await db.execute(sql`INSERT INTO pipeline_jobs(type,payload,status) SELECT 'enrich_t0',jsonb_build_object('mint','busy-'||i),'pending' FROM generate_series(1,12) i`);
 expect((await runSniperHoldStep(db)).promotedRetired).toBe(0);expect((await held(db,'hot')).sniper_hold).toBe(true);
 }finally{await client.close()}
 });
});
