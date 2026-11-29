import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { claimJobs, enqueueJob, gainRefreshMints, updateToken } from "@/lib/db/repo";
import {
  flushMultiIntelAlerts, isMultiIntelActive, loadMultiMap, multiBody, multiIntelMints, multiTitle, refreshMultiIntel, runMultiIntelStep,
} from "@/lib/multi-intel";
import { DEFAULT_FILTERS, filterRows, sortRows, type TokenRow } from "@/lib/tokens/view";
import { loadRug, RUGCHECK_BREAKER_TIMEOUTS } from "@/lib/market";

const T = "Multi11111111111111111111111111111111111111pump";
const U = "Solo111111111111111111111111111111111111111pump";
const BIG = "Huge11111111111111111111111111111111111111pump";
const W = (n: number) => `Wallet${n}`.padEnd(44, "x");

describe("Multi Intel", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  let n = 0;
  const ev = async (wallet: string, mint: string, side: "buy" | "sell" | "unknown", opts: { err?: boolean; ageMin?: number } = {}) => {
    n += 1;
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs)
      VALUES (${`sig${n}`}, ${wallet}, ${mint}, ${side}, ${opts.err ?? false}, now() - (${opts.ageMin ?? 5} * interval '1 minute'), now() - (${opts.ageMin ?? 5} * interval '1 minute'), '{}')`);
  };
  beforeAll(async () => {
    await applyMigrations(db);
    for (const i of [1, 2, 3, 4]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
    for (const [mint, mc] of [[T, 20_000], [U, 8_000], [BIG, 900_000_000]] as const) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at) VALUES (${mint}, ${mint.slice(0, 4)}, 'watching', 50, 80, ${mc}, now())`);
    }
  }, 30_000);
  afterAll(async () => { await client.close(); });

  it("counts only distinct tracked wallets that BOUGHT; sells, failed txs, repeats and removed wallets do not count", async () => {
    await ev(W(1), T, "buy", { ageMin: 30 });
    await ev(W(1), T, "buy", { ageMin: 20 });           // same wallet again: still 1
    await ev(W(2), T, "sell", { ageMin: 10 });          // sell: ignored
    await ev(W(3), T, "buy", { err: true, ageMin: 9 });  // failed tx: ignored
    await ev("RemovedWallet".padEnd(44, "z"), T, "buy"); // not tracked: ignored
    await ev(W(1), U, "buy"); await ev(W(2), U, "sell");
    await refreshMultiIntel(db);
    expect((await loadMultiMap(db)).size).toBe(0);
    await ev(W(2), T, "buy", { ageMin: 8 });
    await ev(W(1), BIG, "buy"); await ev(W(2), BIG, "buy");
    await refreshMultiIntel(db);
    const m = await loadMultiMap(db);
    expect(m.get(T)!.wallets).toBe(2);
    expect(m.get(T)!.labels).toEqual(["Wallet 1", "Wallet 2"]);
    expect(m.has(U)).toBe(false);
  });

  it("alerts once at 2, never twice for the same count, again at 3; skips tokens over the max MC", async () => {
    const fetcher = vi.fn(async () => new Response("ok", { status: 200 }));
    process.env.NTFY_TOPIC = "test-topic";
    const first = await flushMultiIntelAlerts(db, { fetcher: fetcher as unknown as typeof fetch });
    expect(first.claimed).toBe(1);             // T leased; BIG is over the max MC: marked, not pushed
    expect(first.sent).toBe(1);
    expect(first.skipped).toBe(1);
    const body = JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.topic).toBe("test-topic");
    expect(body.title).toBe(multiTitle({ symbol: "Mult", mint: T, count: 2, confidence: 80, name: null, locked: false }));
    expect(body.title).toBe("🔥 KEEL · $Mult");
    expect(body.message).toContain("Keel Intel: 2");
    expect(body.message).toContain("Conf 80");
    expect(body.message).not.toContain("Wallet 1");
    expect(body.click).toMatch(/^https:\/\/gmgn\.ai\/sol\/token\//);
    const again = await flushMultiIntelAlerts(db, { fetcher: fetcher as unknown as typeof fetch });
    expect(again.claimed).toBe(0);
    await ev(W(4), T, "buy", { ageMin: 1 });
    await refreshMultiIntel(db);
    await flushMultiIntelAlerts(db, { fetcher: fetcher as unknown as typeof fetch });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const second = JSON.parse((fetcher.mock.calls[1] as unknown as [string, { body: string }])[1].body);
    expect(second.message).toContain("Keel Intel: 3");
    expect(second.message).not.toContain("(was 2)");
    expect(second.message).not.toContain("Wallet");
    vi.stubGlobal("fetch", fetcher);
    await runMultiIntelStep(db);                // the per-tick step: nothing new, nothing sent
    vi.unstubAllGlobals();
    expect(fetcher).toHaveBeenCalledTimes(2);   // no repeat
    delete process.env.NTFY_TOPIC;
  });

  it("body uses the lock format plus Keel Intel: N, with no wallet names", () => {
    const body = multiBody({ mint: T, symbol: "X", name: "Token X", count: 2, previous: 0, labels: ["A", "B"], reachedAt: null, mcapUsd: 12_000, liqUsd: null, confidence: 71, locked: true });
    expect(body).toContain("Keel Intel: 2");
    expect(body).toContain("Conf 71");
    expect(body).toContain("MC $12.00k");
    expect(body).toContain("Plan: TP +45% / SL −30%");
    expect(body).not.toContain("A, B");
    expect(body).not.toContain("Wallet");
    expect(multiTitle({ mint: T, symbol: "X", name: "Token X", count: 2, confidence: 71, locked: true }))
      .toBe("🔥 KEEL · $X (Token X)");
  });

  it("retries a failed Multi Intel push and does not re-alert a previously sent count after a disable drops it", async () => {
    process.env.NTFY_TOPIC = "test-topic";
    const failMint = "Retry1111111111111111111111111111111111111pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at)
      VALUES (${failMint}, 'Rtry', 'watching', 50, 80, 15000, now())`);
    await ev(W(1), failMint, "buy", { ageMin: 4 });
    await ev(W(2), failMint, "buy", { ageMin: 3 });
    await refreshMultiIntel(db);
    const failing = vi.fn(async () => { throw new Error("network"); });
    const first = await flushMultiIntelAlerts(db, { fetcher: failing as unknown as typeof fetch });
    expect(first.claimed).toBe(1);
    expect(first.sent).toBe(0);
    const row = asRows<{ status: string; attempts: number; kind: string; tier: number }>(
      await db.execute(sql`SELECT status, attempts, kind, tier FROM intel_alerts WHERE mint = ${failMint} AND tier = 0`),
    )[0];
    expect(row).toMatchObject({ status: "failed", attempts: 1, kind: "entry", tier: 0 });
    const ok = vi.fn(async () => new Response("ok", { status: 200 }));
    const retry = await flushMultiIntelAlerts(db, { fetcher: ok as unknown as typeof fetch });
    expect(retry.sent).toBe(1);
    const sent = asRows<{ status: string }>(await db.execute(sql`SELECT status FROM intel_alerts WHERE mint = ${failMint} AND tier = 0`))[0];
    expect(sent.status).toBe("sent");
    await db.execute(sql`UPDATE wallets SET enabled = false WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    const afterDrop = asRows<{ wallet_count: number }>(await db.execute(sql`SELECT wallet_count FROM multi_intel WHERE mint = ${failMint}`))[0];
    expect(afterDrop.wallet_count).toBeLessThan(2);
    const quiet = vi.fn(async () => new Response("ok", { status: 200 }));
    await db.execute(sql`UPDATE wallets SET enabled = true WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    const again = await flushMultiIntelAlerts(db, { fetcher: quiet as unknown as typeof fetch });
    expect(again.sent).toBe(0);
    expect(quiet).not.toHaveBeenCalled();
    delete process.env.NTFY_TOPIC;
  });

  it("is first in the priority refresh, the job queue, and held out of the archive sweep", async () => {
    expect(await multiIntelMints(db)).toContain(T);
    expect((await gainRefreshMints(db, 5))[0]).toBe(T);
    await enqueueJob(db, "enrich_t0", { mint: U }, new Date(Date.now() - 1000));
    await enqueueJob(db, "recheck_t60", { mint: T }, new Date(Date.now() - 1000));
    const claimed = await claimJobs(db, 1);
    expect(claimed[0].payload.mint).toBe(T);    // Multi Intel recheck beats a higher-priority job type of a normal token
    expect(await isMultiIntelActive(db, T)).toBe(true);
    await updateToken(db, T, { status: "archived", archiveReason: "lifeless", archivedAt: new Date() });
    const row = asRows<{ status: string }>(await db.execute(sql`SELECT status FROM tokens WHERE mint = ${T}`))[0];
    expect(row.status).toBe("watching");
  });

  it("board filter + sort: min wallets 2/3/4, off by default", () => {
    const mk = (mint: string, wallets: number | null): TokenRow => ({
      mint, symbol: mint, name: null, imageUrl: null, status: "watching", createdAt: null, priceUsd: 1, mcapUsd: 20_000, entryMcapUsd: null, liqUsd: null, volH1: null,
      holders: null, confidence: 70, confDelta: null, safety: null, momentum: null, flow: null, gainPct: null, peakGainPct: null, drawdownPct: null, late: false,
      conviction: false, launchpad: null, gmgn: null, lock: null,
      multi: wallets ? { wallets, labels: [], detail: [], reachedAt: "2026-11-28T00:00:00Z", lastBuyAt: null } : null,
    });
    const rows = [mk("a", null), mk("b", 2), mk("c", 3), mk("d", 4)];
    const base = { ...DEFAULT_FILTERS, only: [] as never[] };
    expect(filterRows(rows, base).length).toBe(4);
    expect(filterRows(rows, { ...base, multiMin: 2 }).map((r) => r.mint)).toEqual(["b", "c", "d"]);
    expect(filterRows(rows, { ...base, multiMin: 3 }).map((r) => r.mint)).toEqual(["c", "d"]);
    expect(filterRows(rows, { ...base, multiMin: 4 }).map((r) => r.mint)).toEqual(["d"]);
    expect(sortRows(rows, "multi", "desc").map((r) => r.mint)).toEqual(["d", "c", "b", "a"]);
  });

  it("RugCheck: a full-report timeout falls back to the summary; a burst of timeouts trips the breaker", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/report")) throw new Error("The operation was aborted due to timeout");
      return new Response(JSON.stringify({ score_normalised: 5, risks: [] }), { status: 200 });
    }));
    const rep = await loadRug(db, "FallbackMint".padEnd(44, "q"));
    expect(rep?.normalised).toBe(5);
    expect(calls.map((c) => c.split("/").pop())).toEqual(["report", "summary"]);
    for (let i = 0; i < RUGCHECK_BREAKER_TIMEOUTS; i++) await db.execute(sql`INSERT INTO provider_calls (provider, status) VALUES ('rugcheck', 0)`);
    calls.length = 0;
    expect(await loadRug(db, "OtherMint".padEnd(44, "q"))).toBeNull();
    expect(calls.length).toBe(0);
    vi.unstubAllGlobals();
  });
});
