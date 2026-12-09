import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asJson, asRows } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";
import { type MentionSources, type MentionSummary, type Platform, summarizeMentions } from "./mentions";
import { normalizeMentions, searchMentions } from "./monid";

type Token = { mint: string; name: string | null; symbol: string | null };
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export async function loadMentions(db: AppDb, mint: string): Promise<MentionSources> {
  const [row] = asRows<{ sources: unknown }>(await db.execute(sql`SELECT sources FROM token_public_mentions WHERE mint = ${mint}`));
  return asJson<MentionSources>(row?.sources) ?? {};
}

export async function loadMentionSummaries(db: AppDb, mints: string[]): Promise<Record<string, MentionSummary>> {
  if (!mints.length) return {};
  const rows = asRows<{ mint: string; sources: unknown }>(await db.execute(sql`
    SELECT mint, sources FROM token_public_mentions WHERE mint IN (${sql.join(mints.map((mint) => sql`${mint}`), sql`, `)})
  `));
  return Object.fromEntries(rows.map((row) => [row.mint, summarizeMentions(asJson<MentionSources>(row.sources) ?? {})]));
}

async function reserveSearch(db: AppDb, mint: string, calls: number): Promise<MentionSources> {
  return db.transaction(async (tx) => {
    const [row] = asRows<{ sources: unknown }>(await tx.execute(sql`
      INSERT INTO token_public_mentions (mint) VALUES (${mint})
      ON CONFLICT (mint) DO UPDATE SET attempted_at = now()
      WHERE token_public_mentions.attempted_at <= now() - interval '1 hour'
      RETURNING sources
    `));
    if (!row) throw new HttpError(429, "This token was checked recently. Try again in an hour.");
    const now = Date.now();
    const hour = Math.floor(now / HOUR_MS);
    const day = Math.floor(now / DAY_MS);
    // A 20-call UTC bucket also bounds any rolling hour to at most 40 calls.
    const budget = asRows(await tx.execute(sql`
      INSERT INTO public_mention_budget (id, hour_bucket, day_bucket, hourly_calls, daily_calls)
      VALUES (1, ${hour}, ${day}, ${calls}, ${calls})
      ON CONFLICT (id) DO UPDATE SET
        hour_bucket = EXCLUDED.hour_bucket,
        day_bucket = EXCLUDED.day_bucket,
        hourly_calls = CASE WHEN public_mention_budget.hour_bucket = EXCLUDED.hour_bucket
          THEN public_mention_budget.hourly_calls + EXCLUDED.hourly_calls ELSE EXCLUDED.hourly_calls END,
        daily_calls = CASE WHEN public_mention_budget.day_bucket = EXCLUDED.day_bucket
          THEN public_mention_budget.daily_calls + EXCLUDED.daily_calls ELSE EXCLUDED.daily_calls END
      WHERE public_mention_budget.hour_bucket <= EXCLUDED.hour_bucket
        AND public_mention_budget.day_bucket <= EXCLUDED.day_bucket
        AND (public_mention_budget.hour_bucket <> EXCLUDED.hour_bucket OR public_mention_budget.hourly_calls + EXCLUDED.hourly_calls <= 20)
        AND (public_mention_budget.day_bucket <> EXCLUDED.day_bucket OR public_mention_budget.daily_calls + EXCLUDED.daily_calls <= 150)
      RETURNING id
    `));
    if (!budget.length) throw new HttpError(429, "Public mentions search budget reached. Try again later.");
    return asJson<MentionSources>(row.sources) ?? {};
  });
}

export async function refreshMentions(db: AppDb, key: string, mint: string) {
  const [token] = asRows<Token>(await db.execute(sql`SELECT mint, name, symbol FROM tokens WHERE mint = ${mint}`));
  if (!token) throw new HttpError(404, "Token not found.");
  const platforms: Platform[] = ["reddit", "youtube"];
  if (process.env.MONID_TIKTOK_ENABLED === "1") platforms.push("tiktok");
  const previous = await reserveSearch(db, mint, platforms.length);
  const query = (token.name || token.symbol)?.trim().slice(0, 96);
  const results = await Promise.allSettled(platforms.map(async (platform) => {
    const output = await searchMentions(key, platform, query ? `${query} Solana` : mint);
    const checkedAt = new Date().toISOString();
    const items = normalizeMentions(output, platform, token, checkedAt);
    const earlier = new Map(previous[platform]?.items.map((item) => [item.url, item]));
    return {
      checkedAt,
      items: items.map((item) => ({
        ...item,
        firstSeenAt: earlier.get(item.url)?.firstSeenAt ?? item.firstSeenAt,
        confirmed: item.confirmed || (earlier.get(item.url)?.confirmed ?? false),
      })),
    };
  }));
  const updates: MentionSources = {};
  const unavailable: Platform[] = [];
  for (const [index, result] of results.entries()) {
    const platform = platforms[index]!;
    if (result.status === "fulfilled") updates[platform] = result.value;
    else {
      unavailable.push(platform);
      // Reason only (HTTP status / schema message); never includes the key.
      const reason = result.reason instanceof Error ? result.reason.message : "unknown";
      console.warn(`[keel] public mentions ${platform} failed: ${reason.slice(0, 160)}`);
    }
  }
  if (unavailable.length === platforms.length) {
    // A failed search shouldn't use up this token's once-an-hour check.
    await db.execute(sql`UPDATE token_public_mentions SET attempted_at = now() - interval '1 hour' WHERE mint = ${mint}`).catch(() => undefined);
    throw new HttpError(502, "Public mentions search is temporarily unavailable. Saved results are still available.");
  }
  await db.execute(sql`UPDATE token_public_mentions SET sources = sources || ${JSON.stringify(updates)}::jsonb WHERE mint = ${mint}`);
  return { sources: { ...previous, ...updates }, unavailable };
}
