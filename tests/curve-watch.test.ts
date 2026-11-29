import { buyMcapUsd } from "@/lib/curve/watch";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { CURVE_PROGRAMS, MAIN_WALLET, curveLabel, curveStateOf, loadCurveWatch } from "@/lib/curve/watch";
import { enabledWallets } from "@/lib/db/repo";

const [PUMP, DBC, LAUNCH] = CURVE_PROGRAMS;
const AMM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const JUP = "JUP6LkbZbjS1jKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

describe("curveStateOf", () => {
  it("reads the exchange id: dbc and pumpfun are curves, anything else is migrated", () => {
    expect(curveStateOf("meteoradbc")).toBe("meteora_dbc");
    expect(curveStateOf("meteora")).toBe("migrated");
    expect(curveStateOf("meteoradbc", "meteora_damm_v2")).toBe("migrated");   // DBC pair left behind after migration
    expect(curveStateOf("meteoradbc", "meteora_virtual_curve")).toBe("meteora_dbc");
    expect(curveStateOf("pumpfun")).toBe("pump_curve");
    expect(curveStateOf("pumpswap")).toBe("migrated");
    expect(curveStateOf("raydium")).toBe("migrated");
    expect(curveStateOf(null, "meteora_virtual_curve")).toBe("meteora_dbc");
    expect(curveStateOf(null, "meteora_damm_v2", true)).toBe("migrated");
    expect(curveStateOf(null, null, false)).toBe("unknown");
    expect(curveLabel("meteora_dbc")).toBe("On Meteora curve");
  });
});

describe("Curve Watch", () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let n = 0;
  const mint = (c: string) => c.repeat(4) + "2".repeat(36) + "pump";
  const tok = async (m: string, sym: string, conf: number | null, dex: string | null, mcap = 20_000, gmgn: Record<string, unknown> | null = null) => {
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, dex_id, gmgn)
      VALUES (${m}, ${sym}, 'watching', 50, ${conf}, ${mcap}, ${dex}, ${gmgn ? JSON.stringify(gmgn) : null}::jsonb)`);
  };
  const ev = async (wallet: string, m: string, programs: string[], side = "buy", err = false) => {
    n += 1;
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs, sol_delta, token_delta)
      VALUES (${`cw${n}`}, ${wallet}, ${m}, ${side}, ${err}, now(), now(), ${`{${programs.join(",")}}`}::text[], -0.4, 1000)`);
  };

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    await applyMigrations(db as never);
  });
  afterAll(async () => { await pg.close(); });

  it("migration 0035 tracks the main wallet (reuses an existing row, never renames it) and adds dex_id", async () => {
    const rows = asRows<{ label: string; enabled: boolean }>(await db.execute(sql`SELECT label, enabled FROM wallets WHERE address = ${MAIN_WALLET}`));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.enabled).toBe(true);
    await db.execute(sql`UPDATE wallets SET label = 'Knee' WHERE address = ${MAIN_WALLET}`);
    const stmts = readFileSync("db/migrations/0035_curve_watch.sql", "utf8").split(";").map((s) => s.trim()).filter((s) => /^(--[^\n]*\n)*\s*INSERT INTO wallets/.test(s));
    expect(stmts).toHaveLength(1);
    await db.execute(sql.raw(stmts[0]!));
    expect(asRows<{ label: string }>(await db.execute(sql`SELECT label FROM wallets WHERE address = ${MAIN_WALLET}`))[0]!.label).toBe("Knee");
    expect(asRows(await db.execute(sql`SELECT count(*) FROM information_schema.columns WHERE table_name = 'tokens' AND column_name = 'dex_id'`))[0]).toMatchObject({ count: 1 });
  });

  it("only polls the requested wallet", async () => {
    await db.execute(sql`INSERT INTO wallets (address, label, enabled) VALUES ('OtherWallet1111111111111111111111111111111111', 'Other', true)`);
    expect((await enabledWallets(db as never, 10, [MAIN_WALLET])).map((w) => w.address)).toEqual([MAIN_WALLET]);
    expect((await enabledWallets(db as never, 10)).length).toBeGreaterThanOrEqual(2);
  });

  it("set A: on the Meteora curve with conf >= 77 or locked; migrated, low-conf and non-DBC tokens stay out", async () => {
    const A1 = mint("a"), A2 = mint("b"), A3 = mint("c"), A4 = mint("d"), A5 = mint("e"), A6 = mint("f");
    await tok(A1, "DBC80", 80, "meteoradbc");
    await tok(A2, "DBC70", 70, "meteoradbc");                       // conf too low, no lock
    await tok(A3, "DBCLK", 60, "meteoradbc");                       // locked
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd) VALUES (${A3}, 'DBCLK', now(), 80, 20000)`);
    await tok(A4, "MIGR", 90, "meteoradbc", 50_000, { launchpad: "meteora_virtual_curve", exchange: "meteora_damm_v2" }); // DBC-born but migrated
    await tok(A5, "GMGNC", 78, null, 20_000, { launchpad: "meteora_virtual_curve", exchange: "meteora_virtual_curve" }); // no dex id yet: GMGN says on curve
    await tok(A6, "PUMPC", 90, "pumpfun");                          // pump curve is not Meteora
    const rows = await loadCurveWatch(db);
    const a = rows.filter((r) => r.tags.includes("meteora77")).map((r) => r.s).sort();
    expect(a).toEqual(["DBC80", "DBCLK", "GMGNC"]);
    expect(rows.find((r) => r.s === "DBCLK")!.locked).toBe(true);
    expect(rows.find((r) => r.s === "DBC80")!.state).toBe("meteora_dbc");
  });

  it("set B: only real main-wallet buys made through a curve program; transfers, failed txs, other wallets, post-migration buys are out", async () => {
    const B1 = mint("g"), B2 = mint("h"), B3 = mint("i"), B4 = mint("j"), B5 = mint("k"), B6 = mint("l"), B7 = mint("m");
    await tok(B1, "PUMPB", 55, "pumpfun"); await ev(MAIN_WALLET, B1, [PUMP, JUP]);
    await tok(B2, "MIGRB", 66, "pumpswap"); await ev(MAIN_WALLET, B2, [PUMP]); await ev(MAIN_WALLET, B2, [AMM]); // bought on the curve, migrated since
    await tok(B3, "AMMONLY", 80, "pumpswap"); await ev(MAIN_WALLET, B3, [AMM]);                              // post-migration buy only
    await tok(B4, "XFER", 80, "pumpfun"); await ev(MAIN_WALLET, B4, [PUMP], "transfer_in");
    await tok(B5, "FAILED", 80, "pumpfun"); await ev(MAIN_WALLET, B5, [PUMP], "buy", true);
    await tok(B6, "OTHERW", 80, "pumpfun"); await ev("OtherWallet1111111111111111111111111111111111", B6, [PUMP]);
    await tok(B7, "LLAB", 72, "launchlab"); await ev(MAIN_WALLET, B7, [LAUNCH]); await ev(MAIN_WALLET, mint("n"), [DBC]); // second mint has no token row
    const rows = await loadCurveWatch(db);
    const b = rows.filter((r) => r.tags.includes("main"));
    expect(b.map((r) => r.s).sort()).toEqual(["LLAB", "MIGRB", "PUMPB", mint("n").slice(0, 5)].sort());
    const migrated = b.find((r) => r.s === "MIGRB")!;
    expect(migrated.state).toBe("migrated");
    expect(migrated.buys).toBe(1);   // only the curve buy counts
    expect(b.find((r) => r.s === "PUMPB")).toMatchObject({ state: "pump_curve", cf: 55, mc: 20_000 });
    expect(b.every((r) => r.buyAt != null && r.sol != null && r.sol > 0)).toBe(true);
  });

  it("a token in both sets carries both tags", async () => {
    const BOTH = mint("p");
    await tok(BOTH, "BOTH", 85, "meteoradbc"); await ev(MAIN_WALLET, BOTH, [DBC]);
    const r = (await loadCurveWatch(db)).find((x) => x.s === "BOTH")!;
    expect(r.tags.sort()).toEqual(["main", "meteora77"]);
  });
});

describe("Curve Watch CRY-50 additions", () => {
  it("pump.fun pair left in DexScreener but GMGN already names another exchange = migrated", async () => {
    const { curveStateOf } = await import("@/lib/curve/watch");
    expect(curveStateOf("pumpfun", "pump_amm", true)).toBe("migrated");
    expect(curveStateOf("pumpfun", "pump", false)).toBe("pump_curve");
    expect(curveStateOf("pumpfun", null, true)).toBe("pump_curve");
  });
  it("MC at buy: NYX, 0.182 SOL for 1,069,178.8 tokens, 1B supply, SOL $69.7 = about $11.9K", () => {
    const mc = buyMcapUsd("8GtGDshohaYFsUaZGeVAS2i7Zgm3W537DrGtoVAbVM6upump", 0.182030233, 1069178.804967, 69.71, null, null)!;
    expect(mc).toBeGreaterThan(11_700);
    expect(mc).toBeLessThan(12_000);
    expect(buyMcapUsd("X", 1, 1, null, null, null)).toBeNull();
  });
});
