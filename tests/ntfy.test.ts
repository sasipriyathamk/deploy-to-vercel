import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {
  factsFromRow,
  flushNtfyAlerts,
  ntfyBody,
  ntfyEnabled,
  ntfyPayload,
  ntfyTitle,
  ntfyWarning,
} from "@/lib/alerts/ntfy";

const mint = "FuKY3dk7QmpbDdQRjzbjB3G6PiCuqKNvN4dAWDpwpump";

afterEach(() => {
  delete process.env.NTFY_TOPIC;
});

describe("ntfy payload", () => {
  const facts = {
    mint,
    symbol: "OpenIndex",
    name: "Open Index",
    confidence: 82,
    safety: 80,
    momentum: 70,
    flow: 65,
    mcapUsd: 48_200,
    liqUsd: 12_000,
    buysH1: 416,
    sellsH1: 410,
    changeH1: 35,
    volH1: 84_000,
    smart: 43,
    kol: 0,
    bundlerRate: 0.09,
  };

  it("formats sandwich and keel80 titles, body, click, and DexScreener action", () => {
    expect(ntfyTitle("sandwich", facts)).toBe("🥪 SANDWICH · $OpenIndex (Open Index)");
    expect(ntfyTitle("conf80_lock", facts)).toBe("🔥 KEEL 82 LOCK · $OpenIndex (Open Index)");
    expect(ntfyTitle("multi_intel", facts)).toBe("🔥 KEEL 82 · $OpenIndex (Open Index)");
    expect(ntfyTitle("multi_intel", { ...facts, locked: true })).toBe("🔥 KEEL 82 LOCK · $OpenIndex (Open Index)");
    expect(ntfyWarning(facts)).toBeNull();
    const body = ntfyBody(facts);
    expect(body).toContain("Conf 82 | Safety 80 · Momentum 70 · Flow 65");
    expect(body).toContain("MC $48.20k · Liq $12.00k");
    expect(body).toContain("1h Buys/Sells 416/410 · 1h Chg +35.0% · 1h Vol $84.00k");
    expect(body).toContain("Smart 43 · KOL 0");
    expect(body).not.toContain("Keel Intel:");
    expect(body).toContain("Plan: TP +45% / SL −30%");
    const intel = ntfyBody({ ...facts, keelIntel: 3 });
    expect(intel).toContain("Keel Intel: 3");
    expect(intel).not.toMatch(/Wallet\s/i);
    expect(intel).toContain("Plan: TP +45% / SL −30%");
    const payload = ntfyPayload("sandwich", facts, "topic-x");
    expect(payload.priority).toBe(4);
    expect(payload.tags).toEqual(["sandwich"]);
    expect(payload.click).toBe(`https://gmgn.ai/sol/token/${mint}`);
    expect(payload.actions).toEqual([
      { action: "view", label: "DexScreener", url: `https://dexscreener.com/solana/${mint}` },
    ]);
    expect(ntfyPayload("keel80", facts, "topic-x").priority).toBe(3);
  });

  it("warns only on MC > $60k, KOL >= 4, or bundler > 20%", () => {
    expect(ntfyWarning({ mint, mcapUsd: 60_000, kol: 3, bundlerRate: 0.2 })).toBeNull();
    expect(ntfyWarning({ mint, mcapUsd: 60_001, kol: 4, bundlerRate: 0.22 })).toBe(
      "⚠️ MC over $60k · KOL 4+ · bundler 22%",
    );
  });

  it("prefers GMGN snapshot fields over Keel and wallet-follow fallbacks", () => {
    const facts = factsFromRow({
      mint,
      symbol: "KEEL",
      name: "Keel Name",
      wf_symbol: "WF",
      wf_name: "Wf Name",
      confidence: 81,
      sv_confidence: 70,
      last_mcap_usd: 10_000,
      sv_mcap_usd: 5_000,
      last_buys_h1: 1,
      last_sells_h1: 2,
      last_vol_h1: 100,
      gmgn: { safety: 88, momentum: 77, flow: 66, mcapUsd: 25_000, liqUsd: 8_000, buys1h: 10, sells1h: 4, change1h: 12.5, volume1h: 9_000, smartDegen: 15, renowned: 1, bundlerRate: 0.05 },
    });
    expect(facts).toMatchObject({
      symbol: "KEEL",
      name: "Keel Name",
      confidence: 81,
      safety: 88,
      mcapUsd: 25_000,
      buysH1: 10,
      changeH1: 12.5,
      volH1: 9_000,
      smart: 15,
      kol: 1,
    });
  });
});

describe("ntfy flush", () => {
  it("is disabled when NTFY_TOPIC is unset", () => {
    delete process.env.NTFY_TOPIC;
    expect(ntfyEnabled()).toBe(false);
  });

  it("does not push lock or sandwich alerts; Multi Intel is the only live ntfy", async () => {
    process.env.NTFY_TOPIC = "test-topic";
    const db = drizzle(new PGlite(), { schema });
    await applyMigrations(db);
    await db.execute(sql`INSERT INTO tokens (mint, symbol, name, confidence, last_mcap_usd) VALUES
      ('new80pump', 'NEW', 'New', 82, 25000)`);
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, relock)
      VALUES ('new80pump', 'NEW', now(), 82, 24000, true)`);
    await db.execute(sql`INSERT INTO wallet_follow_tokens (wallet, mint, first_buy_at, first_buy_sol, survivor, keel_handoff, keel_handoff_at, symbol, name)
      VALUES ('W1', 'newsandpump', now(), 1, true, 'inserted', now(), 'SAND', 'Sandwich')`);
    const posts: unknown[] = [];
    const fetcher = (async (_url: unknown, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body)));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    expect(await flushNtfyAlerts(db, { fetcher })).toEqual({ sandwich: 0, keel80: 0 });
    expect(posts).toHaveLength(0);
  });
});
