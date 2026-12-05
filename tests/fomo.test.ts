import { describe, expect, it } from "vitest";
import { FomoClient } from "@/lib/fomo/client";
import { buildPanel } from "@/lib/fomo/panel";
import { parseHolders, parseTape, parseTheses } from "@/lib/fomo/parse";
import { primarySource, type FomoSource, type R } from "@/lib/fomo/sources";
import { classify } from "@/lib/callouts/group";

const T0 = Date.parse("2026-12-05T00:43:29.897Z");
const thesis = (id: string, at: number) => ({ id, createdAt: new Date(at).toISOString(), userHandle: `u${id}`, comment: { comment: "x", numLikes: 1, marketCapAtCreation: 1000 }, authorTrade: { usdValue: 5, realizedPnlUsd: 0, unrealizedPnlUsd: 1 } });

function fake(over: Partial<FomoSource> & { name?: FomoSource["name"] } = {}): FomoSource {
  const ok = <T,>(v: T): Promise<R<T>> => Promise.resolve({ ok: true, v });
  return {
    name: "fomo", windowed: false,
    theses: () => ok({ items: parseTheses({ responseObject: { items: [thesis("a", T0 - 60_000), thesis("b", T0 + 60_000)], hasNextPage: false, count: 2 } }).items, hasNext: false, count: 2, lastId: "b" }),
    tape: () => ok(parseTape({ responseObject: { items: [{ type: "swap_buy", id: "1", createdAt: new Date(T0 + 120_000).toISOString(), usdAmount: 50, userHandle: "z", marketCap: 20000 }], hasNextPage: false } })),
    holders: () => ok(parseHolders({ responseObject: [{ topHolders: [{ user: { userHandle: "h" }, value: 100, pnl: 1 }], totalHolders: 7 }] })),
    devs: () => ok({ count: 0 }),
    ...over,
  };
}

describe("fomo panel", () => {
  it("builds panel + shadow snapshot with before/after lock flags and IST-independent epoch math", async () => {
    let snap: Record<string, unknown> | null = null;
    const p = await buildPanel("M", { sources: [fake()], anchor: { kind: "lock", at: T0, mcapNow: 10000 }, now: T0 + 40 * 60_000, snapshot: async (r) => { snap = r as never; } });
    expect(p.status).toBe("ok");
    expect(p.window?.items.map((t) => t.rel)).toEqual(["before", "after"]);
    expect(snap).toMatchObject({ preLockTheses: 1, post30Theses: 1, tapeBuyUsd30m: 50, tapeNetUsd30m: 50, holdersTotal: 7 });
  });
  it("no theses and token without a lock still render", async () => {
    const empty = fake({ theses: () => Promise.resolve({ ok: true, v: { items: [], hasNext: false, count: 0, lastId: null } }), holders: () => Promise.resolve({ ok: true, v: { total: null, items: [] } }) });
    const p = await buildPanel("M", { sources: [empty], anchor: { kind: "intel", at: null, mcapNow: null } });
    expect(p.status).toBe("ok");
    expect(p.newest).toEqual([]);
  });
  it("primary down (429) falls back to the next source; all down is unavailable, never throws", async () => {
    const down = fake({ theses: async () => ({ ok: false, reason: "rate_limited" }), tape: async () => ({ ok: false, reason: "rate_limited" }), holders: async () => ({ ok: false, reason: "rate_limited" }), devs: async () => ({ ok: false, reason: "rate_limited" }) });
    const p = await buildPanel("M", { sources: [down, fake({ name: "pumpfomo" })], anchor: { kind: "lock", at: T0, mcapNow: null } });
    expect(p.sources).toEqual(["pumpfomo"]);
    const none = await buildPanel("M", { sources: [down], anchor: { kind: "lock", at: T0, mcapNow: null } });
    expect(none.status).toBe("unavailable");
  });
  it("client: 431 / 429 / missing env are values, and a rotated refresh token is persisted", async () => {
    const calls: string[] = [];
    let rotated: string | null = null;
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url.includes("privy")) return new Response(JSON.stringify({ token: "a.b.c", refresh_token: "NEW" }), { status: 200 });
      return new Response('{"error":"unauthorized"}', { status: 431 });
    }) as unknown as typeof fetch;
    const c = new FomoClient({ fetchImpl, gapMs: 0, retryDelayMs: 1, refreshSource: async () => "OLD", onRotate: async (n) => { rotated = n; } });
    const r = await c.get("/x", {}, Date.now() + 5000);
    expect(r).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(rotated).toBe("NEW");
    const none = new FomoClient({ fetchImpl, refreshSource: async () => null });
    expect(await none.get("/x", {}, Date.now() + 1000)).toMatchObject({ ok: false, reason: "missing_env" });
    expect(primarySource(none).windowed).toBe(true);
  });
  it("callout groups", () => {
    const base = { conf: 82, entryMcap: 20000, curMcap: 30000, momentum: 70, archetype: "fresh", pumpfun: true, kol: 0, smart: 0, relock: false, boosted: false, stage: "active" };
    expect(classify(base).group).toBe("allowed");
    expect(classify({ ...base, kol: 3 }).group).toBe("strong");
    expect(classify({ ...base, momentum: 50, smart: 70 }).group).toBe("watch");
    expect(classify({ ...base, archetype: "revival" }).group).toBe("excluded");
    expect(classify({ ...base, curMcap: 9000 }).group).toBe("excluded");
    expect(classify({ ...base, conf: 90 }).group).toBe("allowed");
  });
});
