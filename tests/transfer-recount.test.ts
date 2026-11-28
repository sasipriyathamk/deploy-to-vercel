import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { flushMultiIntelAlerts, loadMultiMap, refreshMultiIntel, removeFakeMultiIntel } from "@/lib/multi-intel";

const FAKE = "Fake11111111111111111111111111111111111111pump";
const REAL = "Real11111111111111111111111111111111111111pump";
const MIXED = "Mixd11111111111111111111111111111111111111pump";
const W = (n: number) => `Wallet${n}`.padEnd(44, "x");
const PLAIN = "{ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL,TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA,11111111111111111111111111111111}";
const PUMP = "{6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P,TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA}";

describe("transfers are not buys: recount", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  let n = 0;
  const ev = async (wallet: string, mint: string, side: string, programs: string, sol = 0) => {
    n += 1;
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs, sol_delta, token_delta)
      VALUES (${`sig${n}`}, ${wallet}, ${mint}, ${side}, false, now() - interval '5 minutes', now() - interval '5 minutes', ${programs}::text[], ${sol}, 49500)`);
  };
  const sent = async (mint: string) => asRows<{ kind: string }>(await db.execute(sql`SELECT kind FROM keel_notifications WHERE mint = ${mint} ORDER BY kind`)).map((r) => r.kind);

  beforeAll(async () => {
    await applyMigrations(db);
    for (const i of [1, 2, 3, 4]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
    for (const m of [FAKE, REAL, MIXED]) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at) VALUES (${m}, ${m.slice(0, 4)}, 'watching', 50, 70, 20000, now())`);
    }
    // Old parser: every incoming token was a buy.
    for (const i of [1, 2, 3]) await ev(W(i), FAKE, "buy", PLAIN);
    await ev(W(1), REAL, "buy", PUMP, -0.5); await ev(W(2), REAL, "buy", PUMP, -0.4);
    await ev(W(1), MIXED, "buy", PUMP, -0.5); await ev(W(2), MIXED, "buy", PLAIN); await ev(W(3), MIXED, "buy", PLAIN);
    await refreshMultiIntel(db);
    for (const [m, k] of [[FAKE, 2], [FAKE, 3], [REAL, 2], [MIXED, 2], [MIXED, 3]] as const) {
      await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, sent_at, notified_at) VALUES (${m}, ${`multi:${k}`}, 'sent', 1, now(), now())`);
    }
    await db.execute(sql`UPDATE multi_intel SET notified_count = wallet_count`);
  }, 30_000);
  afterAll(async () => { await client.close(); });

  it("starts with the fake token as Multi Intel x3 (the bug)", async () => {
    const map = await loadMultiMap(db);
    expect(map.get(FAKE)!.wallets).toBe(3);
    expect(map.get(MIXED)!.wallets).toBe(3);
    expect(map.get(REAL)!.wallets).toBe(2);
  });

  it("migration 0031 widens the side check and re-reads plain-program buys as transfers", async () => {
    await db.execute(sql`UPDATE raw_events SET side = 'transfer_in' WHERE programs <@ ${PLAIN}::text[] AND side = 'buy'`);
    const rows = asRows<{ side: string; n: number }>(await db.execute(sql`SELECT side, count(*)::int AS n FROM raw_events GROUP BY side`));
    expect(Object.fromEntries(rows.map((r) => [r.side, r.n]))).toEqual({ buy: 3, transfer_in: 5 });
    await expect(db.execute(sql`UPDATE raw_events SET side = 'airdrop' WHERE signature = 'sig1'`)).rejects.toThrow();
  });

  it("recount deletes fake Multi Intel rows, keeps real ones, sends nothing, keeps notified_count of the survivors", async () => {
    const fetcher = vi.fn(async () => new Response("ok", { status: 200 }));
    process.env.NTFY_TOPIC = "test-topic";
    await refreshMultiIntel(db);
    const map = await loadMultiMap(db);
    expect(map.has(FAKE)).toBe(false);           // 0 real buys
    expect(map.has(MIXED)).toBe(false);           // 1 real buy + 2 transfers: only 1 wallet
    expect(map.get(REAL)!.wallets).toBe(2);       // 2 real buys stays
    expect(map.get(REAL)!.labels).toEqual(["Wallet 1", "Wallet 2"]);
    const out = await removeFakeMultiIntel(db, "transfer_in recount");
    expect(out.alertRowsVoided).toBe(4);          // FAKE x2 + MIXED x2; REAL multi:2 stays
    expect(out.rowsRemoved).toBe(2);              // FAKE and MIXED are no longer Multi Intel at all
    expect(out.removed.sort()).toEqual([FAKE, MIXED].sort());
    const rowsLeft = asRows<{ mint: string }>(await db.execute(sql`SELECT mint FROM multi_intel`)).map((r) => r.mint);
    expect(rowsLeft).toEqual([REAL]);
    const flushed = await flushMultiIntelAlerts(db, { fetcher: fetcher as unknown as typeof fetch });
    expect(flushed.claimed).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
    const notified = asRows<{ mint: string; notified_count: number }>(await db.execute(sql`SELECT mint, notified_count FROM multi_intel`));
    expect(Object.fromEntries(notified.map((r) => [r.mint, Number(r.notified_count)]))).toEqual({ [REAL]: 2 });
    expect(await sent(REAL)).toEqual(["multi:2"]);
    expect(await sent(FAKE)).toEqual([]);
    const log = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM multi_intel_recount_log WHERE reason = 'transfer_in recount'`));
    expect(Number(log[0]!.n)).toBe(6);   // 4 alert rows + 2 multi_intel rows
    delete process.env.NTFY_TOPIC;
  });

  it("a real second buyer after the recount alerts once at 2 (the fake count does not suppress it)", async () => {
    const fetcher = vi.fn(async () => new Response("ok", { status: 200 }));
    process.env.NTFY_TOPIC = "test-topic";
    await ev(W(4), MIXED, "buy", PUMP, -0.3);
    await refreshMultiIntel(db);
    expect((await loadMultiMap(db)).get(MIXED)!.wallets).toBe(2);
    const first = await flushMultiIntelAlerts(db, { fetcher: fetcher as unknown as typeof fetch });
    expect(first.sent).toBe(1);
    const again = await flushMultiIntelAlerts(db, { fetcher: fetcher as unknown as typeof fetch });
    expect(again.claimed).toBe(0);
    expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body).message).toContain("Keel Intel: 2");
    delete process.env.NTFY_TOPIC;
  });

  it("a wallet that is only disabled keeps its sent rows (no void)", async () => {
    await db.execute(sql`UPDATE wallets SET enabled = false WHERE address = ${W(2)}`);
    const out = await removeFakeMultiIntel(db, "noop");
    expect(out.alertRowsVoided).toBe(0);
    expect(out.rowsRemoved).toBe(0);
    await db.execute(sql`UPDATE wallets SET enabled = true WHERE address = ${W(2)}`);
  });
});
