import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { syncConf80 } from "@/lib/conf80/book";
import { CONF80_LOCK_VETO_SQL } from "@/lib/logic/lock-vetoes";
import { insiderVeto, conf80LockVeto } from "@/lib/logic/lock-vetoes";
import { insiderSupplyPctOf } from "@/lib/market";
import { peakSince } from "@/lib/live/ohlcv";
import { aPlusInputFromSources } from "@/lib/alerts/a-plus";
import { expireStaleFollowUps } from "@/lib/capture/worker";
import { refreshMultiIntel, loadMultiMap } from "@/lib/multi-intel";

describe("insider veto = share of supply, not wallet count", () => {
  it("JOB (385 insider wallets, 22.5% of supply, 7,897 holders) is no longer blocked", () => {
    expect(insiderVeto({ graphInsiders: 385, insiderSupplyPct: 22.5, totalHolders: 7_897 })).toBe(false);
    const now = new Date();
    expect(conf80LockVeto({ now, graphInsiders: 385, insiderSupplyPct: 22.5, totalHolders: 7_897, top10Pct: 18 })).toBeNull();
  });
  it("blocks at >= 30% of supply regardless of count", () => {
    expect(insiderVeto({ graphInsiders: 4, insiderSupplyPct: 30 })).toBe(true);
    expect(insiderVeto({ graphInsiders: 4, insiderSupplyPct: 29.9 })).toBe(false);
  });
  it("without a supply share, blocks only an extreme insiders/holders ratio; the count alone never blocks", () => {
    expect(insiderVeto({ graphInsiders: 9_665, totalHolders: 10_000 })).toBe(true);
    expect(insiderVeto({ graphInsiders: 385, totalHolders: 7_897 })).toBe(false);
    expect(insiderVeto({ graphInsiders: 9_665 })).toBe(false);
  });
  it("computes supply share from insiderNetworks currentHolding (tokenAmount fallback)", () => {
    const rep = { graphInsidersDetected: 385, token: { supply: 974_100_000_000_000 },
      insiderNetworks: [{ type: "transfer", size: 385, tokenAmount: 300_000_000_000_000, currentHolding: 218_900_000_000_000 }] };
    expect(insiderSupplyPctOf(rep)).toBeCloseTo(22.47, 1);
    expect(insiderSupplyPctOf({ graphInsidersDetected: 0, token: { supply: 1 } })).toBe(0);
    expect(insiderSupplyPctOf({ graphInsidersDetected: 12, token: { supply: 1000 } })).toBeNull();
  });
  it("caps a network at what its k largest non-LP holders really hold (Impeach: 7 wallets '41.8%', top-7 hold 19.8%)", () => {
    const supply = 1_000_000;
    const top = [
      { owner: "AMMpool1111111111111111111111111111111111111", address: "AMMacct1111111111111111111111111111111111111", pct: 14.1 },
      ...[5.8, 2.9, 2.6, 2.4, 2.1, 2.0, 2.0, 1.9, 1.7].map((pct, i) => ({ owner: `Holder${i}`.padEnd(44, "h"), address: `Acct${i}`.padEnd(44, "a"), pct })),
    ];
    const rep = { graphInsidersDetected: 7, token: { supply }, topHolders: top,
      knownAccounts: { AMMpool1111111111111111111111111111111111111: { name: "Pump Fun AMM", type: "AMM" } },
      insiderNetworks: [{ type: "transfer", size: 7, activeAccounts: 7, tokenAmount: 418_000, currentHolding: 418_000 }] };
    expect(insiderSupplyPctOf(rep)).toBeCloseTo(19.8, 1);
  });
  it("treats an impossible >100% report as unknown (WINTER: 1,759-wallet network '182%' of supply)", () => {
    const rep = { graphInsidersDetected: 1764, totalHolders: 1044, token: { supply: 1000 },
      insiderNetworks: [{ type: "transfer", size: 1759, activeAccounts: 1759, currentHolding: 1822 }] };
    expect(insiderSupplyPctOf(rep)).toBeNull();
    // ...so the ratio fallback decides: more linked wallets than holders is extreme.
    expect(insiderVeto({ graphInsiders: 1764, insiderSupplyPct: null, totalHolders: 1044 })).toBe(true);
  });
});

describe("Conf80 lock integrity (pglite)", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const mk = (p: string) => p.padEnd(44, "1");
  const JOB = mk("Job"), HEAVY = mk("Heavy"), PEND = mk("Pend"), RE = mk("Relock"), CURVE = mk("Curve"), UNKNOWN = mk("Uncertain"), CONFLICT = mk("Conflict");
  const lock = async (mint: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM conf80_locks WHERE mint = ${mint}`))[0];
  const ready = async (mint: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM conf80_ready WHERE mint = ${mint}`))[0];
  const seedReceipt = async (mint:string) => db.execute(sql`UPDATE tokens SET mcap_at=price_at,market_receipt=jsonb_build_object(
    'v',1,'mint',mint,'baseMint',mint,'pool','fixture-pool','scope','pool','source','dexscreener',
    'observedAt',floor(extract(epoch from price_at)*1000)::bigint,'receivedAt',floor(extract(epoch from price_at)*1000)::bigint,
    'clockKind','provider_received','status','valid','capOrigin','dexscreener.marketCap','fields',jsonb_build_object(
      'price',last_price_usd,'mc',last_mcap_usd,'liq',last_liq_usd,'volH1',last_vol_h1,'changeH1',last_price_change_h1))
    WHERE mint=${mint}`);
  beforeAll(async () => {
    await applyMigrations(db);
    const rows: [string, number | null, number | null, number | null, boolean][] = [
      // mint, top10, insiders, insider supply %, graduated
      [JOB, 18, 385, 22.5, true],
      [HEAVY, 25, 40, 41, true],
      [PEND, null, null, null, true],
      [RE, 20, 0, 0, true],
      [CURVE, 20, 0, 0, false],
      [UNKNOWN, 20, 0, 0, false],
      [CONFLICT, 20, 0, 0, false],
    ];
    for (const [mint, top10, ins, pct, grad] of rows) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, price_at,
          pair_created_at, top10_pct, rug_insiders, insider_supply_pct, total_holders, rug_full_at, graduated)
        VALUES (${mint}, ${mint.slice(0, 5)}, 'watching', 90, 85, 20000, 0.00002, now(), now(), now() - interval '5 hours',
          ${top10}, ${ins}, ${pct}, 7897, ${pct == null ? null : new Date().toISOString()}::timestamptz, ${grad})`);
      await seedReceipt(mint);
    }
    await db.execute(sql`UPDATE tokens SET dex_id='pumpfun' WHERE mint IN (${CURVE},${UNKNOWN},${CONFLICT})`);
    await db.execute(sql`UPDATE tokens SET gmgn='{"exchange":"pump_amm"}'::jsonb WHERE mint=${CONFLICT}`);
    await db.execute(sql`INSERT INTO token_checks(mint,stage,payload) VALUES
      (${CURVE},'gain_refresh','{"snap":{"dexId":"pumpfun","migrated":false}}'::jsonb),
      (${CONFLICT},'gain_refresh','{"snap":{"dexId":"pumpfun","migrated":false}}'::jsonb)`);
    // RE was locked before a rebuild at $9K.
    await db.execute(sql`INSERT INTO conf80_lock_ledger (mint, first_locked_at, first_entry_mcap_usd, last_locked_at)
      VALUES (${RE}, now() - interval '6 hours', 9000, now() - interval '6 hours')`);
  }, 30_000);
  afterAll(async () => { await client.close(); });

  it("locks the 385-insider/22.5% token, blocks the 41%-of-supply token", async () => {
    await syncConf80(db);
    expect(await lock(JOB)).toBeTruthy();
    expect(await lock(HEAVY)).toBeUndefined();
  });

  it("missing top-10/insider data holds the lock (pending, not a pass), then locks tagged unverified after 10 min", async () => {
    expect(await lock(PEND)).toBeUndefined();
    const r = (await ready(PEND))!;
    expect(r.reason).toBe("holders_pending");
    expect(r.holders_pending_at).toBeTruthy();
    await db.execute(sql`UPDATE conf80_ready SET holders_pending_at = now() - interval '11 minutes' WHERE mint = ${PEND}`);
    await syncConf80(db);
    const l = (await lock(PEND))!;
    expect(l).toBeTruthy();
    expect(l.holders_unverified).toBe(true);
    expect((await lock(JOB))!.holders_unverified).toBe(false);
  });

  it("an old-veto token (>= 80 insider wallets) never locks on the timeout without a measured supply share", async () => {
    const M = mk("Many");
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, price_at, pair_created_at, top10_pct, rug_insiders, graduated)
      VALUES (${M}, 'MANY', 'watching', 90, 85, 20000, 0.00002, now(), now(), now() - interval '5 hours', 15, 385, true)`);
    await seedReceipt(M);
    await syncConf80(db);
    await db.execute(sql`UPDATE conf80_ready SET holders_pending_at = now() - interval '30 minutes' WHERE mint = ${M}`);
    await syncConf80(db);
    expect(await lock(M)).toBeUndefined();
    expect((await ready(M))!.reason).toBe("holders_pending");
    await db.execute(sql`UPDATE tokens SET insider_supply_pct = 22.5, total_holders = 7894, rug_full_at = now() WHERE mint = ${M}`);
    await syncConf80(db);
    expect((await lock(M))!.holders_unverified).toBe(false);
  });

  it("holder data arriving during the hold locks it verified", async () => {
    const M = mk("Late");
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, price_at, pair_created_at, graduated)
      VALUES (${M}, 'LATE', 'watching', 90, 85, 20000, 0.00002, now(), now(), now() - interval '5 hours', true)`);
    await seedReceipt(M);
    await syncConf80(db);
    expect(await lock(M)).toBeUndefined();
    await db.execute(sql`UPDATE tokens SET top10_pct = 22, rug_insiders = 0 WHERE mint = ${M}`);
    await syncConf80(db);
    expect((await lock(M))!.holders_unverified).toBe(false);
  });

  it("a re-lock keeps the FIRST lock time/MC and is flagged; a fresh mint is not", async () => {
    const l = (await lock(RE))!;
    expect(l.relock).toBe(true);
    expect(Number(l.first_entry_mcap_usd)).toBe(9000);
    expect(new Date(String(l.first_locked_at)).getTime()).toBeLessThan(new Date(String(l.locked_at)).getTime() - 5 * 3600_000);
    const j = (await lock(JOB))!;
    expect(j.relock).toBe(false);
    expect(String(j.first_locked_at)).toBe(String(j.locked_at));
    const led = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM conf80_lock_ledger WHERE mint = ${RE}`))[0]!;
    expect(Number(led.lock_count)).toBe(2);
    expect(Number(led.first_entry_mcap_usd)).toBe(9000);
  });

  it("a rebuild (locks table wiped) re-locks as relock, never a second first-lock", async () => {
    await db.execute(sql`DELETE FROM conf80_locks WHERE mint = ${JOB}`);
    await db.execute(sql`DELETE FROM conf80_ready WHERE mint = ${JOB}`);
    await syncConf80(db);
    expect((await lock(JOB))!.relock).toBe(true);
  });

  it("tags a lock taken on the bonding curve", async () => {
    expect((await lock(CURVE))!.pre_graduation).toBe(true);
    expect((await lock(UNKNOWN))!.pre_graduation).toBe(false);
    expect((await lock(CONFLICT))!.pre_graduation).toBe(false);
    expect((await lock(JOB))!.pre_graduation).toBe(false);
  });

  it("the SQL veto never blocks on missing data (NULL-safe)", async () => {
    const ok = asRows<{ ok: boolean }>(await db.execute(sql.raw(`SELECT ${CONF80_LOCK_VETO_SQL} AS ok
      FROM (SELECT NULL::timestamptz AS pair_created_at, NULL::timestamptz AS first_seen_at, NULL::float8 AS last_price_change_h1,
        NULL::float8 AS last_vol_h1, NULL::float8 AS last_mcap_usd, NULL::float8 AS rugcheck_normalised, NULL::float8 AS insider_supply_pct,
        385 AS rug_insiders, NULL::int AS total_holders, NULL::float8 AS top10_pct) t`)))[0]!;
    expect(ok.ok).toBe(true);
  });

  it("a price older than 5 minutes is not fresh enough to lock", async () => {
    const S = mk("Stale");
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, price_at, pair_created_at, top10_pct, graduated)
      VALUES (${S}, 'STALE', 'watching', 90, 85, 20000, 0.00002, now() - interval '8 minutes', now() - interval '8 minutes', now() - interval '5 hours', 20, true)`);
    await seedReceipt(S);
    await syncConf80(db);
    expect(await lock(S)).toBeUndefined();
    expect((await ready(S))!.reason).toBe("mcap_unknown");
  });

  it("expires never-started follow-up snapshots more than 2h past due; lock snapshots are untouched", async () => {
    await db.execute(sql`DELETE FROM capture_snapshots`);
    await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, due_at, groups) VALUES
      (${JOB}, 'f360', now() - interval '3 hours', '{1}'), (${RE}, 'f360', now() - interval '30 minutes', '{1}'), (${PEND}, 'lock', now() - interval '5 hours', '{1}')`);
    expect(await expireStaleFollowUps(db)).toBe(1);
    const st = asRows<{ mint: string; kind: string; status: string }>(await db.execute(sql`SELECT mint, kind, status FROM capture_snapshots ORDER BY id`));
    expect(st.map((s) => s.status)).toEqual(["expired", "pending", "pending"]);
  });

  it("disabled wallets do not count toward Multi Intel, and counts can drop", async () => {
    const W = (i: number) => `W${i}`.padEnd(44, "w");
    for (const i of [1, 2, 3]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
    let n = 0;
    for (const i of [1, 2, 3]) {
      n += 1;
      await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs)
        VALUES (${`s${n}`}, ${W(i)}, ${JOB}, 'buy', false, now(), now(), '{}')`);
    }
    await refreshMultiIntel(db);
    expect((await loadMultiMap(db)).get(JOB)!.wallets).toBe(3);
    await db.execute(sql`UPDATE wallets SET enabled = false WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    const m = (await loadMultiMap(db)).get(JOB)!;
    expect(m.wallets).toBe(2);
    expect(m.labels).toEqual(["Wallet 1", "Wallet 3"]);
    await db.execute(sql`UPDATE wallets SET enabled = false WHERE address = ${W(3)}`);
    await refreshMultiIntel(db);
    expect((await loadMultiMap(db)).has(JOB)).toBe(false);
  });
});

describe("peaks and A+ freshness", () => {
  it("lock peak ignores the candle that started before the lock", () => {
    const lockAt = 1_000_000 + 30_000; // 30s into a 1-minute candle
    const candles = [
      { t: 1_000_000, o: 1, h: 5, l: 1, c: 1, v: 1 }, // pre-lock spike in the lock minute
      { t: 1_060_000, o: 1, h: 2, l: 1, c: 1, v: 1 },
    ];
    expect(peakSince(candles, lockAt, 60_000)!.high).toBe(5);
    expect(peakSince(candles, lockAt, 60_000, { strictAfter: true })).toEqual({ high: 2, at: 1_060_000 });
  });

  it("A+ ignores GMGN safety older than 60 minutes", () => {
    const now = new Date("2026-11-28T12:00:00Z");
    const fresh = aPlusInputFromSources({ gmgn: { safety: 90, at: now.getTime() - 10 * 60_000 } }, now);
    const stale = aPlusInputFromSources({ gmgn: { safety: 90, at: now.getTime() - 2 * 3600_000 } }, now);
    expect(fresh.safety).toBe(90);
    expect(stale.safety).toBeNull();
  });
});
