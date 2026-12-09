import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { loadMentionSummaries, refreshMentions } from "@/lib/socials/mention-store";
import { normalizeMentions, searchMentions } from "@/lib/socials/monid";

const mint = "CFNunHXyEyAMn5VBHfgh4iUuePCdeuCc2rTG8Ppopump";
const token = { mint, name: "Ocean Cat", symbol: "OCAT" };
const sample = {
  posts: [
    { title: "Ocean Cat update", selftext: mint, permalink: "/r/solana/comments/abc/one", created_utc: 1780000000 },
    { title: "Ocean Cat update", permalink: "/r/solana/comments/abc/duplicate", created_utc: 1780000000 },
    { title: "OCAT on Solana", permalink: "/r/solana/comments/def/two" },
    { title: "OCATAPULT", permalink: "/r/solana/comments/ghi/three" },
    { title: "Ocean Cat", permalink: "https://reddit.com.evil.example/r/solana/comments/jkl" },
  ],
};

afterEach(() => vi.unstubAllGlobals());

it("deduplicates mentions, preserves mint evidence and checks the destination", () => {
  const items = normalizeMentions(sample, "reddit", token, "2026-12-08T00:00:00Z");
  expect(items.map((item) => [item.url, item.confirmed])).toEqual([
    ["https://www.reddit.com/r/solana/comments/abc", true],
    ["https://www.reddit.com/r/solana/comments/def", false],
  ]);
  expect(items[0]?.publishedAt).toBe("2026-05-28T20:26:40.000Z");
});

it("refuses to run if inspection shows a fee", async () => {
  const endpoint = { provider: "free", endpoint: "/free/reddit/search", price: { amount: 0 } };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ results: [endpoint] }))
    .mockResolvedValueOnce(Response.json({ ...endpoint, price: { amount: 0, flatFee: 1 } }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(searchMentions("test-key", "reddit", mint)).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

describe("mentions cache", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema });

  beforeAll(async () => {
    await applyMigrations(db);
    await db.execute(sql`INSERT INTO tokens (mint, name, symbol) VALUES (${mint}, ${token.name}, ${token.symbol})`);
  });

  afterAll(() => pg.close());

  it("saves partial results and rejects a second refresh during the cooldown", async () => {
    const fetchMock = vi.fn(async (url: string, options: RequestInit) => {
      const input = JSON.parse(String(options.body));
      const endpoint = { provider: "free", endpoint: "/free/reddit/search", price: { amount: 0 } };
      if (url.endsWith("/discover")) return Response.json({ results: [endpoint] });
      if (url.endsWith("/inspect")) return Response.json({ ...endpoint, inputSchema: { properties: { query: { type: "string" } } } });
      expect(input).toEqual({ provider: "free", endpoint: "/free/reddit/search", input: { query: "Ocean Cat Solana" } });
      return Response.json({ status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: sample });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await refreshMentions(db, "test-key", mint);
    expect(result.unavailable).toContain("youtube");
    expect(await loadMentionSummaries(db, [mint])).toEqual({ [mint]: { checked: true, confirmed: 1, possible: 1 } });
    const callCount = fetchMock.mock.calls.length;
    await expect(refreshMentions(db, "test-key", mint)).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(callCount);
  });
  it("rolls back the token claim when the global budget is exhausted", async () => {
    await db.execute(sql`UPDATE token_public_mentions SET attempted_at = now() - interval '2 hours' WHERE mint = ${mint}`);
    const hour = Math.floor(Date.now() / 3_600_000);
    const day = Math.floor(Date.now() / 86_400_000);
    await db.execute(sql`INSERT INTO public_mention_budget VALUES (1, ${hour}, ${day}, 20, 20)
      ON CONFLICT (id) DO UPDATE SET hour_bucket = ${hour}, day_bucket = ${day}, hourly_calls = 20, daily_calls = 20`);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(refreshMentions(db, "test-key", mint)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("budget") });
    await expect(refreshMentions(db, "test-key", mint)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("budget") });
    expect(fetchMock).not.toHaveBeenCalled();
  });

});

describe("current Monid response shapes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts nested prices and the structured input, and treats a no-match 404 as empty", async () => {
    const { searchMentions } = await import("@/lib/socials/monid");
    const price = { type: "PER_CALL", amount: { value: 0, currency: "USD" } };
    const endpoint = { provider: "sft", endpoint: "/free/reddit/search", price };
    const runs: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/discover")) return Response.json({ results: [endpoint] });
      if (url.endsWith("/inspect")) {
        return Response.json({ ...endpoint, input: { body: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } });
      }
      runs.push(JSON.parse(String(options.body)));
      return Response.json({ runId: "r1", status: "COMPLETED", providerResponse: { httpStatus: 404 } }, { status: 404 });
    }));
    await expect(searchMentions("k", "reddit", "Ocean Cat")).resolves.toEqual([]);
    expect(runs).toEqual([{ provider: "sft", endpoint: "/free/reddit/search", input: { body: { query: "Ocean Cat" } } }]);
  });

  it("still refuses a paid endpoint", async () => {
    const { searchMentions } = await import("@/lib/socials/monid");
    const endpoint = { provider: "sft", endpoint: "/free/reddit/search", price: { type: "PER_CALL", amount: { value: 0.001, currency: "USD" } } };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [endpoint] })));
    await expect(searchMentions("k", "reddit", "x")).rejects.toThrow("not found");
  });
});
