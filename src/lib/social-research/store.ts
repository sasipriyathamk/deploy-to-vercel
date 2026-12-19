/** Saved social-research reports. Display only — not read by confidence, locks, Intel or alerts. */
import type { NarrativeReport } from "./narrative";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";
import { platformOf, rollupAuthors } from "./classify";
import { COOLDOWN_MINUTES, DAILY_FETCH_CAP, type AuthorRollup, type JudgedPost, type LinkMatch, type PostClass, type SocialCounts, type SocialProfileView, type SocialReportView, type SocialStory, type SocialSubscores, type SourceNote } from "./types";

type Db = Pick<AppDb, "execute" | "transaction">;

const DAY_MS = 86_400_000;

export async function reserveFetch(db: Db, mint: string): Promise<void> {
  await db.transaction(async (tx) => {
    const claimed = asRows(await tx.execute(sql`
      INSERT INTO social_research_guard (mint) VALUES (${mint})
      ON CONFLICT (mint) DO UPDATE SET attempted_at = now()
      WHERE social_research_guard.attempted_at <= now() - interval '10 minutes'
      RETURNING mint
    `));
    if (!claimed.length) throw new HttpError(429, `This token was fetched in the last ${COOLDOWN_MINUTES} minutes. Try again shortly.`);
    const day = Math.floor(Date.now() / DAY_MS);
    const budget = asRows(await tx.execute(sql`
      INSERT INTO social_research_budget (id, day_bucket, daily_fetches)
      VALUES (1, ${day}, 1)
      ON CONFLICT (id) DO UPDATE SET
        day_bucket = EXCLUDED.day_bucket,
        daily_fetches = CASE WHEN social_research_budget.day_bucket = EXCLUDED.day_bucket
          THEN social_research_budget.daily_fetches + 1 ELSE 1 END
      WHERE social_research_budget.day_bucket <= EXCLUDED.day_bucket
        AND (social_research_budget.day_bucket <> EXCLUDED.day_bucket OR social_research_budget.daily_fetches + 1 <= ${DAILY_FETCH_CAP})
      RETURNING daily_fetches
    `));
    if (!budget.length) throw new HttpError(429, "Social research is capped at 100 fetches a day. Try again tomorrow.");
  });
}

export type SavedReport = {
  mint: string;
  heat: number;
  subscores: SocialSubscores;
  counts: SocialCounts;
  story: SocialStory | null;
  aiError: string | null;
  monidCostUsd: number | null;
  aiCostUsd: number | null;
  sources: SourceNote[];
  timing: { lockAt: number | null; firstRealAt: number | null; narrative?: NarrativeReport };
  posts: JudgedPost[];
  profiles: SocialProfileView[];
};

function subscoresOf(value: unknown): SocialSubscores {
  const row = asJson<Partial<SocialSubscores>>(value) ?? {};
  const n = (key: keyof SocialSubscores) => (typeof row[key] === "number" && Number.isFinite(row[key]) ? row[key] : 0);
  return {
    velocity: n("velocity"), reach: n("reach"), quality: n("quality"), spread: n("spread"),
    fomo: n("fomo"), spamPenalty: n("spamPenalty"), profilePenalty: n("profilePenalty"),
  };
}

function countsOf(value: unknown): SocialCounts {
  const row = asJson<Partial<SocialCounts>>(value) ?? {};
  const n = (key: keyof SocialCounts) => (typeof row[key] === "number" && Number.isFinite(row[key]) ? row[key] : 0);
  return {
    posts: n("posts"), verified: n("verified"), tickerOnly: n("tickerOnly"), good: n("good"), shill: n("shill"), spam: n("spam"),
    fomoCount: n("fomoCount"), fomoAuthors: n("fomoAuthors"), fomoLikes: n("fomoLikes"), fomoBeforeLock: n("fomoBeforeLock"),
  };
}

export async function saveReport(db: Db, report: SavedReport): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = asRows<{ id: unknown }>(await tx.execute(sql`
      INSERT INTO social_reports (mint, heat, subscores, counts, ai, ai_error, monid_cost_usd, ai_cost_usd, sources, timing)
      VALUES (
        ${report.mint}, ${report.heat}, ${JSON.stringify(report.subscores)}::jsonb, ${JSON.stringify(report.counts)}::jsonb,
        ${report.story ? JSON.stringify(report.story) : null}::jsonb, ${report.aiError}, ${report.monidCostUsd}, ${report.aiCostUsd},
        ${JSON.stringify(report.sources)}::jsonb, ${JSON.stringify(report.timing)}::jsonb
      )
      RETURNING id
    `));
    const id = asNumber(row?.id);
    if (id == null) throw new Error("Could not save the social research report.");
    if (report.posts.length) {
      await tx.execute(sql`
        INSERT INTO social_posts (report_id, platform, post_id, url, author, followers, text, published_at, likes, replies, reposts, views, class, ticker_only, weight)
        VALUES ${sql.join(report.posts.map((post) => sql`(
          ${id}, ${post.platform}, ${post.id || null}, ${post.url}, ${post.author || null}, ${post.followers}, ${post.text},
          ${post.publishedAt ? new Date(post.publishedAt).toISOString() : null}::timestamptz,
          ${post.likes}, ${post.replies}, ${post.reposts}, ${post.views}, ${post.cls}, ${post.tickerOnly}, ${post.weight}
        )`), sql`, `)}
      `);
    }
    if (report.profiles.length) {
      await tx.execute(sql`
        INSERT INTO social_profiles (report_id, kind, handle, url, followers, bio, joined_at, username_changes, verified, country, link_match, red_flags, error)
        VALUES ${sql.join(report.profiles.map((profile) => sql`(
          ${id}, ${profile.kind}, ${profile.handle}, ${profile.url}, ${profile.followers}, ${profile.bio},
          ${profile.joinedAt ? new Date(profile.joinedAt).toISOString() : null}::timestamptz,
          ${profile.usernameChanges}, ${profile.verified}, ${profile.country}, ${profile.linkMatch},
          ${JSON.stringify(profile.redFlags)}::jsonb, ${profile.error}
        )`), sql`, `)}
      `);
    }
  });
}

function classOf(value: unknown): PostClass {
  return value === "shill" || value === "spam" ? value : "good";
}

function linkOf(value: unknown): LinkMatch {
  if (value === "match" || value === "mismatch" || value === "unknown" || value === "empty" || value === "unreadable" || value === "none") return value;
  return "unknown";
}

export async function loadSocialReport(db: Pick<AppDb, "execute">, mint: string): Promise<SocialReportView | null> {
  const reports = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT id, fetched_at, heat, subscores, counts, ai, ai_error, monid_cost_usd, ai_cost_usd, sources, timing
    FROM social_reports WHERE mint = ${mint} ORDER BY fetched_at DESC, id DESC LIMIT 2
  `));
  const current = reports[0];
  if (!current) return null;
  const id = asNumber(current.id);
  const fetchedAt = asDate(current.fetched_at)?.getTime();
  if (id == null || fetchedAt == null) return null;
  const postRows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT platform, post_id, url, author, followers, text, published_at, likes, replies, reposts, views, class, ticker_only, weight
    FROM social_posts WHERE report_id = ${id} ORDER BY id
  `));
  const profileRows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT kind, handle, url, followers, bio, joined_at, username_changes, verified, country, link_match, red_flags, error
    FROM social_profiles WHERE report_id = ${id} ORDER BY id
  `));
  const posts = postRows.flatMap((row) => {
    const platform = platformOf(String(row.platform));
    if (!platform) return [];
    const view = {
      platform,
      url: typeof row.url === "string" ? row.url : null,
      author: typeof row.author === "string" ? row.author : null,
      followers: asNumber(row.followers),
      text: typeof row.text === "string" ? row.text : "",
      publishedAt: asDate(row.published_at)?.getTime() ?? null,
      likes: asNumber(row.likes),
      replies: asNumber(row.replies),
      reposts: asNumber(row.reposts),
      views: asNumber(row.views),
      cls: classOf(row.class),
      tickerOnly: row.ticker_only === true || row.ticker_only === "t" || row.ticker_only === "true",
      weight: asNumber(row.weight) ?? 0,
    };
    return [view];
  });
  const judged: JudgedPost[] = posts.map((post) => ({
    ...post,
    id: "",
    author: post.author ?? "",
    quotes: null,
    engagement: null,
  }));
  const authors: AuthorRollup[] = rollupAuthors(judged);
  const previousRow = reports[1];
  const previousAt = asDate(previousRow?.fetched_at)?.getTime() ?? null;
  const timing = asJson<{ lockAt?: number | null; firstRealAt?: number | null; narrative?: NarrativeReport }>(current.timing) ?? {};
  const story = asJson<SocialStory>(current.ai);
  return {
    id,
    mint,
    fetchedAt,
    heat: asNumber(current.heat) ?? 0,
    subscores: subscoresOf(current.subscores),
    previous: previousRow && previousAt != null ? { heat: asNumber(previousRow.heat) ?? 0, subscores: subscoresOf(previousRow.subscores), fetchedAt: previousAt } : null,
    counts: countsOf(current.counts),
    story: story && typeof story.crowd === "string" ? story : null,
    aiError: typeof current.ai_error === "string" ? current.ai_error : null,
    monidCostUsd: asNumber(current.monid_cost_usd),
    aiCostUsd: asNumber(current.ai_cost_usd),
    sources: asJson<SourceNote[]>(current.sources) ?? [],
    timing: { lockAt: typeof timing.lockAt === "number" ? timing.lockAt : null, firstRealAt: typeof timing.firstRealAt === "number" ? timing.firstRealAt : null },
    narrative: timing.narrative?.version === 1 ? timing.narrative : null,
    posts,
    profiles: profileRows.flatMap((row) => {
      const kind = row.kind === "x" || row.kind === "telegram" || row.kind === "website" ? row.kind : null;
      if (!kind) return [];
      return [{
        kind,
        handle: typeof row.handle === "string" ? row.handle : null,
        url: typeof row.url === "string" ? row.url : null,
        followers: asNumber(row.followers),
        bio: typeof row.bio === "string" ? row.bio : null,
        joinedAt: asDate(row.joined_at)?.getTime() ?? null,
        usernameChanges: asNumber(row.username_changes),
        verified: typeof row.verified === "boolean" ? row.verified : null,
        country: typeof row.country === "string" ? row.country : null,
        linkMatch: linkOf(row.link_match),
        redFlags: asJson<string[]>(row.red_flags) ?? [],
        error: typeof row.error === "string" ? row.error : null,
      } satisfies SocialProfileView];
    }),
    authors,
  };
}
