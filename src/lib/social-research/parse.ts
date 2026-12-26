/** Turn Monid payloads into posts and profile fields. Field names follow the catalog summaries. */
import type { PostPlatform, RawPost } from "./types";

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function countOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return clamp(value);
  if (typeof value !== "string") return null;
  const match = value.trim().replace(/,/g, "").match(/^(\d+(?:\.\d+)?)\s*([kmb])?$/i);
  if (!match) return null;
  const mult = match[2] ? { k: 1e3, m: 1e6, b: 1e9 }[match[2].toLowerCase()] ?? 1 : 1;
  return clamp(Number(match[1]) * mult);
}

function clamp(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.min(2_000_000_000, Math.round(value));
}

export function timeOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value > 0 && value < 1e12 ? value * 1000 : value;
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  if (/^\d{10,13}$/.test(trimmed)) {
    const epoch = Number(trimmed);
    return epoch < 1e12 ? epoch * 1000 : epoch;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function idOf(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return textOf(value);
}

function boolOf(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1) return true;
  if (value === "false" || value === 0) return false;
  return null;
}

const POST_KEYS = ["text", "full_text", "caption", "selftext", "message"];

function walk(value: unknown, depth: number, out: Row[]): void {
  if (depth > 6 || value == null) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, out);
    return;
  }
  if (!isRow(value)) return;
  out.push(value);
  for (const key of ["data", "items", "posts", "tweets", "results", "user", "profile", "output", "messages", "rows", "instructions", "entries", "content", "itemContent", "tweet_results", "result", "tweet", "search_by_raw_query", "search_timeline", "timeline"]) {
    if (key in value) walk(value[key], depth + 1, out);
  }
}

function records(value: unknown): Row[] {
  const out: Row[] = [];
  walk(value, 0, out);
  return out;
}

function field(row: Row, ...keys: string[]): unknown {
  for (const key of keys) if (row[key] != null && row[key] !== "") return row[key];
  return undefined;
}

function authorOf(row: Row): string {
  const direct = textOf(field(row, "authorUsername", "author_username", "channel_username", "username", "screen_name"));
  if (direct) return direct;
  const nested = isRow(row.author) ? row.author : isRow(row.user) ? row.user : null;
  if (nested) return textOf(field(nested, "username", "unique_id", "uniqueId", "screen_name", "name"));
  return textOf(row.author);
}

function postText(row: Row): string {
  return textOf(field(row, ...POST_KEYS)).replace(/\s+/g, " ").trim();
}

export function parsePosts(output: unknown, platform: PostPlatform, tickerOnly: boolean): RawPost[] {
  const posts: RawPost[] = [];
  for (const row of records(output)) {
    const legacy = isRow(row.legacy) ? row.legacy : null;
    const r = legacy ? {...row,...legacy, id:row.rest_id??legacy.id_str, user: isRow(row.core) && isRow(row.core.user_results) && isRow(row.core.user_results.result) ? (row.core.user_results.result.legacy??row.core.user_results.result) : row.user} : row;
    const text = postText(r).slice(0, 600);
    if (!text) continue;
    const id = idOf(field(r, "id", "id_str", "aweme_id", "video_id"));
    const url = textOf(field(r, "url", "permalink", "link")) || null;
    posts.push({
      platform,
      id: id || url || "",
      url,
      author: authorOf(r).replace(/^@/, "").slice(0, 80),
      followers: countOf(field(r, "authorFollowers", "author_followers", "channel_subscriber_count", "followers", "follower_count")),
      text,
      publishedAt: timeOf(field(r, "createdUtc", "created_utc", "published_at", "posted_at", "created_at", "created", "createTime")),
      likes: countOf(field(r, "likeCount", "like_count", "likes", "favorite_count")),
      replies: countOf(field(r, "replyCount", "reply_count", "replies")),
      reposts: countOf(field(r, "retweetCount", "retweet_count", "reposts", "retweets", "reposts_count")),
      quotes: countOf(field(r, "quoteCount", "quote_count", "quotes")),
      views: countOf(field(r, "viewCount", "view_count", "views")),
      tickerOnly,
    });
  }
  return posts;
}

export type XProfile = {
  username: string | null;
  name: string | null;
  bio: string | null;
  followers: number | null;
  joinedAt: number | null;
  website: string | null;
  verified: boolean | null;
  location: string | null;
};

export function parseXProfile(output: unknown): XProfile | null {
  const rows = records(output);
  const row = rows.find((item) => field(item, "bio", "description") != null)
    ?? rows.find((item) => field(item, "followers", "follower_count", "followers_count", "followersCount") != null && postText(item) === "");
  if (!row) return null;
  return {
    username: textOf(field(row, "username", "screen_name", "handle")).replace(/^@/, "") || null,
    name: textOf(field(row, "name", "display_name", "displayName")) || null,
    bio: textOf(field(row, "bio", "description")).slice(0, 500) || null,
    followers: countOf(field(row, "followers", "follower_count", "followers_count", "followersCount")),
    joinedAt: timeOf(field(row, "created", "created_at", "joined", "joinedAt")),
    website: textOf(field(row, "website", "url")) || null,
    verified: boolOf(field(row, "verified", "is_verified", "verified_type", "isVerified")),
    location: textOf(field(row, "location")) || null,
  };
}

export type UserAbout = {
  username: string | null;
  usernameChanges: number | null;
  verified: boolean | null;
  country: string | null;
};

export function parseUserAbout(output: unknown): UserAbout | null {
  const row = records(output).find((item) => field(item, "username_change_count", "is_verified", "account_based_in") != null);
  if (!row) return null;
  return {
    username: textOf(field(row, "username")).replace(/^@/, "") || null,
    usernameChanges: countOf(field(row, "username_change_count")),
    verified: boolOf(field(row, "is_verified", "verified")),
    country: textOf(field(row, "account_based_in", "country")) || null,
  };
}

export type RecentTweet = {
  text: string;
  url: string | null;
  engagement: number | null;
  retweet: boolean;
};

export function parseRecentTweets(output: unknown): RecentTweet[] {
  return records(output).flatMap((row) => {
    const text = postText(row);
    if (!text) return [];
    const likes = countOf(field(row, "likes", "likeCount", "like_count", "favorite_count"));
    const replies = countOf(field(row, "replies", "replyCount", "reply_count"));
    const reposts = countOf(field(row, "retweets", "retweetCount", "retweet_count"));
    const quotes = countOf(field(row, "quotes", "quoteCount", "quote_count"));
    const parts = [likes, replies, reposts, quotes];
    return [{
      text: text.slice(0, 280),
      url: textOf(field(row, "url")) || null,
      engagement: parts.every((part) => part == null) ? null : parts.reduce<number>((sum, part) => sum + (part ?? 0), 0),
      retweet: boolOf(field(row, "is_retweet", "retweet")) === true,
    }];
  }).slice(0, 20);
}
