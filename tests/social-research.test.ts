import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { asRows } from "@/lib/db/rows";
import { hasScamLink, isScamHost, judgePosts, postWeight, stripUnknownLinks, textKey } from "@/lib/social-research/classify";
import { crowdHeat, firstRealAt, fomoPoints, profilePenalty, spreadPoints, velocityPoints } from "@/lib/social-research/heat";
import { crowdVerified, telegramChannel, tickerQuery } from "@/lib/social-research/links";
import { telegramPostsCall, xSearchCall, xSearchFallbackCall } from "@/lib/social-research/monid";
import { parsePosts, parseUserAbout, parseXProfile } from "@/lib/social-research/parse";
import { loadSocialReport, reserveFetch, saveReport } from "@/lib/social-research/store";
import type { JudgedPost, RawPost, SocialCounts, SocialSubscores } from "@/lib/social-research/types";

const mint = "CFNunHXyEyAMn5VBHfgh4iUuePCdeuCc2rTG8Ppopump";
let seq = 0;

function post(over: Partial<RawPost> = {}): RawPost {
  seq += 1;
  return {
    platform: "x",
    id: String(seq),
    url: `https://x.com/alice/status/${seq}`,
    author: "alice",
    followers: 100,
    text: `unique note ${seq} about this token launch today`,
    publishedAt: Date.UTC(2026, 5, 1, 0, seq),
    likes: 2,
    replies: 0,
    reposts: 0,
    quotes: 0,
    views: 10,
    tickerOnly: false,
    ...over,
  };
}

const project = { mint, name: "Ocean Cat", symbol: "OCAT", handle: "oceancat" };

describe("classifier", () => {
  it("dedupes by post id and by text once links and the mint are gone", () => {
    const kept = judgePosts([
      post({ id: "same", likes: 1, text: "first long version of the post about the coin" }),
      post({ id: "same", likes: 40, text: "second long version of the post about the coin" }),
    ], mint);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.likes).toBe(40);

    const line = `hello world this is the same post ${mint} https://x.com/a/status/1`;
    const copy = `hello world this is the same post ${mint} https://evil.example/out`;
    expect(textKey(line, mint)).toBe(textKey(copy, mint));
    const collapsed = judgePosts([
      post({ id: "a", author: "alice", text: line, likes: 1 }),
      post({ id: "b", author: "alice", text: copy, likes: 9 }),
    ], mint);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]?.likes).toBe(9);
    expect(judgePosts([post({ id: "g1", text: "gm" }), post({ id: "g2", text: "gm", author: "bob" })], mint)).toHaveLength(2);
  });

  it("marks scam domains, copied templates, dead big accounts and bursts as spam", () => {
    expect(hasScamLink("claim at https://punnip-live.top/now")).toBe(true);
    expect(hasScamLink("chart https://gmgn.ai/sol/token/x")).toBe(false);
    expect(hasScamLink("https://pump.fun/coin/x")).toBe(false);
    expect(isScamHost("vote-now.top")).toBe(true);
    expect(judgePosts([post({ text: "go to https://mcapcomnvote.top/vote", followers: 10, likes: 4 })], mint)[0]?.cls).toBe("spam");

    const quiet = "just a quiet post from this account today";
    expect(judgePosts([post({ followers: 1_500, likes: 0, replies: 0, reposts: 0, quotes: 0, text: quiet })], mint)[0]?.cls).toBe("spam");
    expect(judgePosts([post({ followers: 999, likes: 0, replies: 0, reposts: 0, quotes: 0, text: quiet })], mint)[0]?.cls).toBe("good");
    expect(judgePosts([post({ followers: 5_000, likes: null, replies: null, reposts: null, quotes: null, text: "engagement was not reported here" })], mint)[0]?.cls).toBe("good");

    const template = "This is the same copied announcement for the launch today please read";
    const copied = judgePosts([
      post({ author: "a", text: template }),
      post({ author: "b", text: template }),
      post({ author: "c", text: template }),
    ], mint);
    expect(copied.map((item) => item.cls)).toEqual(["spam", "spam", "spam"]);

    const burst = judgePosts([
      post({ author: "burst", text: "alpha update number one for today" }),
      post({ author: "burst", text: "alpha update number two for today" }),
      post({ author: "burst", text: "alpha update number three today" }),
      post({ author: "burst", text: "alpha update number four today" }),
    ], mint);
    expect(burst.every((item) => item.cls === "spam")).toBe(true);
  });

  it("marks copied call-it posts from big accounts as shill and weights reach by engagement", () => {
    const line = "I called this at 170x before anyone else noticed";
    expect(judgePosts([post({ followers: 8_000, likes: 10, text: line })], mint)[0]?.cls).toBe("shill");
    expect(judgePosts([post({ followers: 12, likes: 1, text: line })], mint)[0]?.cls).toBe("good");
    const pair = judgePosts([
      post({ author: "one", followers: 12, likes: 1, text: line }),
      post({ author: "two", followers: 20, likes: 1, text: line }),
    ], mint);
    expect(pair.map((item) => item.cls)).toEqual(["shill", "shill"]);
    expect(postWeight(1_000, 100)).toBe(0.3);
    expect(postWeight(1_000, 0)).toBe(0);
    expect(stripUnknownLinks("see https://x.com/a/status/1 and https://evil.example/x", new Set(["https://x.com/a/status/1"]))).toBe("see https://x.com/a/status/1 and");
  });
});

describe("crowd heat", () => {
  it("scores the sub-scores, leaves ticker-only out, and clamps the penalties", () => {
    expect(velocityPoints(0)).toBe(0);
    expect(velocityPoints(1)).toBe(4);
    expect(velocityPoints(8)).toBe(20);
    expect(velocityPoints(16)).toBe(25);
    expect(fomoPoints({ count: 10, authors: 4, likes: 1_000, beforeLock: 4 })).toBe(25);
    expect(fomoPoints({ count: 0, authors: 0, likes: 0, beforeLock: 0 })).toBe(0);
    expect(spreadPoints(["x", "telegram", "reddit", "tiktok", "youtube", "fomo"])).toBe(15);
    expect(profilePenalty({ manyUsernameChanges: true, engagementMismatch: true, linkMismatch: true, emptyTelegram: true })).toBe(-10);

    const now = Date.UTC(2026, 5, 2);
    const recent = Array.from({ length: 8 }, (_, index) => post({
      author: `fan${index}`,
      followers: null,
      publishedAt: now - 60_000,
      text: `organic mention number ${index} from a real person`,
    }));
    const hot = crowdHeat({ posts: judgePosts(recent, mint), fomo: { count: 0, authors: 0, likes: 0, beforeLock: 0 }, flags: { manyUsernameChanges: false, engagementMismatch: false, linkMismatch: false, emptyTelegram: false }, now });
    expect(hot.subscores).toMatchObject({ velocity: 20, reach: 0, quality: 15, spread: 3, fomo: 0, spamPenalty: 0, profilePenalty: 0 });
    expect(hot.heat).toBe(38);

    const onlyTicker = recent.map((item) => ({ ...item, tickerOnly: true }));
    expect(crowdHeat({ posts: judgePosts(onlyTicker, mint), fomo: { count: 0, authors: 0, likes: 0, beforeLock: 0 }, flags: { manyUsernameChanges: false, engagementMismatch: false, linkMismatch: false, emptyTelegram: false }, now }).heat).toBe(0);

    const mixed = judgePosts([
      ...Array.from({ length: 5 }, (_, index) => post({ author: `ok${index}`, text: `real comment ${index} on the project today`, followers: null, publishedAt: now - 60_000 })),
      ...Array.from({ length: 5 }, (_, index) => post({ author: `bad${index}`, text: `spam note ${index} https://pumq-lives.top/go`, followers: null, publishedAt: now - 60_000 })),
    ], mint);
    const penalized = crowdHeat({
      posts: mixed,
      fomo: { count: 0, authors: 0, likes: 0, beforeLock: 0 },
      flags: { manyUsernameChanges: false, engagementMismatch: false, linkMismatch: false, emptyTelegram: false },
      now,
    });
    expect(penalized.subscores.spamPenalty).toBe(-10);
    expect(penalized.subscores.quality).toBe(8);

    const wiped = crowdHeat({
      posts: judgePosts([post({ text: "https://comactivgmgn.top/claim", followers: 2_000, likes: 0, replies: 0, reposts: 0, quotes: 0 })], mint),
      fomo: { count: 0, authors: 0, likes: 0, beforeLock: 0 },
      flags: { manyUsernameChanges: true, engagementMismatch: true, linkMismatch: true, emptyTelegram: true },
      now,
    });
    expect(wiped.heat).toBe(0);

    const spam = post({ author: "scammer", text: "https://punnip-live.top/x", publishedAt: now - 5_000 });
    const real = post({ author: "reader", text: "a real dated mention of the token here", publishedAt: now - 50_000, tickerOnly: false });
    const ticker = post({ author: "ticker", text: "ticker only mention of the name here", publishedAt: now - 80_000, tickerOnly: true });
    const judged = judgePosts([spam, real, ticker], mint) as JudgedPost[];
    expect(firstRealAt(judged)).toBe(real.publishedAt);
  });
});

describe("monid request shape", () => {
  it("searches the mint and ticker through a free bounded route, with explicit capped paid fallback", () => {
    expect(xSearchCall(mint)).toEqual({provider:"sft",endpoint:"/free/x/search",input:{query:mint,limit:10},maxCost:0,listPrice:0});
    expect(xSearchFallbackCall(mint)).toMatchObject({provider:"anyapi",endpoint:"/twitter.search",input:{query:mint,queryType:"Latest",max_cost_usd:0.001},maxCost:0.001});
    expect(xSearchCall(tickerQuery("BONK")!).input.query).toBe("$BONK");
    expect(xSearchCall("$CAT").input.query).toBe("$CAT");
    expect(Object.keys(xSearchCall(mint).input)).toEqual(["query", "limit"]);
    expect(telegramPostsCall("durov").input).toEqual({ channel: "durov", timeout: 20 });
    expect(tickerQuery("pump")).toBe("$pump");
    expect(crowdVerified(`bought ${mint} today`, project)).toBe(true);
    expect(crowdVerified("OCAT is up", project)).toBe(false);
    expect(crowdVerified("love Ocean Cat", project)).toBe(true);
    expect(telegramChannel("https://t.me/s/OceanCat").channel).toBe("OceanCat");
    expect(telegramChannel("https://t.me/+abcdef").unreadable).toBe(true);
  });

  it("reads the catalog field names", () => {
    const [tweet] = parsePosts({
      data: { items: [{ id: "99", text: "hello mint", url: "https://x.com/alice/status/99", authorUsername: "alice", authorFollowers: 10, authorVerified: true, createdUtc: 1780000000, likeCount: 2, replyCount: 1, retweetCount: 0, quoteCount: 0, viewCount: 5 }] },
    }, "x", false);
    expect(tweet).toMatchObject({ id: "99", author: "alice", followers: 10, likes: 2, publishedAt: 1780000000000 });
    expect(parseXProfile({ username: "alice", bio: "cats", followers: "1.2K", created: "2020-01-01T00:00:00Z", verified: false })).toMatchObject({ username: "alice", followers: 1200, bio: "cats" });
    expect(parseUserAbout({ username_change_count: 4, is_verified: true, account_based_in: "IN" })).toMatchObject({ usernameChanges: 4, verified: true, country: "IN" });
    const [tg] = parsePosts({ posts: [{ id: 5, url: "https://t.me/chan/5", text: "gm", published_at: "2026-01-01T00:00:00Z", views: 10 }] }, "telegram", false);
    expect(tg).toMatchObject({ id: "5", views: 10, publishedAt: Date.parse("2026-01-01T00:00:00Z") });
  });
});

describe("saved reports", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema });
  const subscores: SocialSubscores = { velocity: 4, reach: 0, quality: 15, spread: 3, fomo: 0, spamPenalty: 0, profilePenalty: 0 };
  const counts: SocialCounts = { posts: 1, verified: 1, tickerOnly: 0, good: 1, shill: 0, spam: 0, fomoCount: 0, fomoAuthors: 0, fomoLikes: 0, fomoBeforeLock: 0 };

  beforeAll(async () => {
    await applyMigrations(db);
    await db.execute(sql`INSERT INTO tokens (mint, name, symbol) VALUES (${mint}, 'Ocean Cat', 'OCAT')`);
  });
  afterAll(() => pg.close());

  it("keeps a 10-minute cooldown and rolls back when the daily cap is hit", async () => {
    await reserveFetch(db, mint);
    await expect(reserveFetch(db, mint)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("10 minutes") });
    const day = Math.floor(Date.now() / 86_400_000);
    await db.execute(sql`UPDATE social_research_guard SET attempted_at = now() - interval '11 minutes' WHERE mint = ${mint}`);
    await db.execute(sql`UPDATE social_research_budget SET day_bucket = ${day}, daily_fetches = 100 WHERE id = 1`);
    await expect(reserveFetch(db, mint)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("100") });
    const [guard] = asRows<{ old: boolean }>(await db.execute(sql`SELECT attempted_at < now() - interval '5 minutes' AS old FROM social_research_guard WHERE mint = ${mint}`));
    expect(guard?.old).toBe(true);
    await db.execute(sql`UPDATE social_research_budget SET daily_fetches = 1 WHERE id = 1`);
    await expect(reserveFetch(db, mint)).resolves.toBeUndefined();
  });

  it("stores a report and the previous heat", async () => {
    const judged = judgePosts([post({ author: "alice", text: "organic mention of the token from alice" })], mint);
    await saveReport(db, {
      mint, heat: 22, subscores, counts, story: { crowd: "Quiet.", narratives: [], redFlags: [], shilling: "Nobody.", backing: "Alice.", fomoAgreement: "No theses." },
      aiError: null, monidCostUsd: 0.00039, aiCostUsd: null, sources: [{ source: "X search (mint)", state: "ok", detail: "1 posts" }],
      timing: { lockAt: null, firstRealAt: judged[0]?.publishedAt ?? null }, posts: judged,
      profiles: [{ kind: "x", handle: "oceancat", url: "https://x.com/oceancat", followers: 10, bio: "cats", joinedAt: Date.UTC(2020, 0, 1), usernameChanges: 4, verified: false, country: "IN", linkMatch: "match", redFlags: ["Username changed 4 times."], error: null }],
    });
    const first = await loadSocialReport(db, mint);
    expect(first?.heat).toBe(22);
    expect(first?.previous).toBeNull();
    expect(first?.posts[0]?.cls).toBe("good");
    expect(first?.story?.backing).toBe("Alice.");
    expect(first?.profiles[0]).toMatchObject({ handle: "oceancat", usernameChanges: 4, linkMatch: "match" });
    await saveReport(db, {
      mint, heat: 30, subscores: { ...subscores, velocity: 8 }, counts, story: null, aiError: "gateway down",
      monidCostUsd: 0.001, aiCostUsd: null, sources: [], timing: { lockAt: null, firstRealAt: null }, posts: [], profiles: [],
    });
    const second = await loadSocialReport(db, mint);
    expect(second?.heat).toBe(30);
    expect(second?.previous?.heat).toBe(22);
    expect(second?.aiError).toBe("gateway down");
  });
});
