/**
 * Crowd heat, 0–100, display only. The model is not allowed to change it.
 *
 * Caps follow the brief. YouTube is included in spread because we fetch it, but six sources
 * at 3 points would pass 15, so the sub-score stays capped at 15. FOMO is both a spread slot
 * (is anyone talking there?) and its own 25-point block (how much, and was it before the lock).
 * Reach is 2 × Σ log10(1 + followers) so one large account cannot fill the 20 by itself:
 * 1,000 followers is about 6 points, and five 10k accounts hit the cap.
 */
import type { JudgedPost, SocialCounts, SocialSubscores } from "./types";

export const VELOCITY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const SPREAD_SOURCES = ["x", "telegram", "reddit", "tiktok", "youtube", "fomo"] as const;

export type FomoScoreInput = { count: number; authors: number; likes: number; beforeLock: number };
export type ProfileFlags = {
  manyUsernameChanges: boolean;
  engagementMismatch: boolean;
  linkMismatch: boolean;
  emptyTelegram: boolean;
};

export function velocityPoints(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 4;
  if (count <= 3) return 8;
  if (count <= 7) return 14;
  if (count <= 15) return 20;
  return 25;
}

export function reachPoints(followers: number[]): number {
  const sum = followers.reduce((total, value) => total + Math.log10(1 + Math.max(0, value)), 0);
  return Math.min(20, Math.round(sum * 2));
}

export function qualityPoints(good: number, shill: number, spam: number): number {
  const total = good + shill + spam;
  if (total <= 0) return 0;
  return Math.round((15 * good) / total);
}

export function spreadPoints(present: Iterable<string>): number {
  const have = new Set(present);
  const count = SPREAD_SOURCES.filter((source) => have.has(source)).length;
  return Math.min(15, count * 3);
}

export function fomoPoints(input: FomoScoreInput): number {
  const count = input.count <= 0 ? 0 : input.count === 1 ? 2 : input.count <= 4 ? 4 : input.count <= 9 ? 6 : 8;
  const authors = input.authors <= 0 ? 0 : input.authors === 1 ? 2 : input.authors <= 3 ? 4 : 7;
  const likes = Math.min(5, Math.round(Math.log10(1 + Math.max(0, input.likes)) * 2));
  const before = input.beforeLock <= 0 ? 0 : input.beforeLock === 1 ? 2 : input.beforeLock <= 3 ? 3 : 5;
  return count + authors + likes + before;
}

export function spamPenalty(shill: number, spam: number, total: number): number {
  if (total <= 0 || shill + spam <= 0) return 0;
  return -Math.min(20, Math.round((20 * (spam + shill)) / total));
}

/** 3 + 3 + 2 + 2, capped at 10. Unknown checks are not flags. */
export function profilePenalty(flags: ProfileFlags): number {
  const points =
    (flags.manyUsernameChanges ? 3 : 0) +
    (flags.engagementMismatch ? 3 : 0) +
    (flags.linkMismatch ? 2 : 0) +
    (flags.emptyTelegram ? 2 : 0);
  return points <= 0 ? 0 : -Math.min(10, points);
}

export function firstRealAt(posts: JudgedPost[]): number | null {
  let best: number | null = null;
  for (const post of posts) {
    if (post.tickerOnly || post.cls === "spam" || post.publishedAt == null) continue;
    if (best == null || post.publishedAt < best) best = post.publishedAt;
  }
  return best;
}

function scoredPosts(posts: JudgedPost[], now: number): JudgedPost[] {
  return posts.filter((post) => {
    if (post.tickerOnly || post.cls === "spam") return false;
    if (post.publishedAt == null) return true;
    return post.publishedAt <= now + 60_000 && now - post.publishedAt <= VELOCITY_WINDOW_MS;
  });
}

export function crowdHeat(input: {
  posts: JudgedPost[];
  fomo: FomoScoreInput;
  flags: ProfileFlags;
  now?: number;
}): { heat: number; subscores: SocialSubscores; counts: SocialCounts } {
  const now = input.now ?? Date.now();
  const real = input.posts.filter((post) => !post.tickerOnly);
  const good = real.filter((post) => post.cls === "good").length;
  const shill = real.filter((post) => post.cls === "shill").length;
  const spam = real.filter((post) => post.cls === "spam").length;
  const recent = scoredPosts(input.posts, now);
  const authors = new Map<string, number>();
  for (const post of real.filter((post) => post.cls !== "spam")) {
    const name = post.author.trim().toLowerCase().replace(/^@/, "");
    const key = name ? `${post.platform}:${name}` : "";
    if (!key || authors.has(key)) continue;
    authors.set(key, Math.max(0, post.followers ?? 0));
  }
  const present = new Set<string>();
  for (const post of real) if (post.cls !== "spam") present.add(post.platform);
  if (input.fomo.count > 0) present.add("fomo");
  const subscores: SocialSubscores = {
    velocity: velocityPoints(recent.length),
    reach: reachPoints([...authors.values()]),
    quality: qualityPoints(good, shill, spam),
    spread: spreadPoints(present),
    fomo: fomoPoints(input.fomo),
    spamPenalty: spamPenalty(shill, spam, real.length),
    profilePenalty: profilePenalty(input.flags),
  };
  const raw = Object.values(subscores).reduce((sum, value) => sum + value, 0);
  return {
    heat: Math.max(0, Math.min(100, raw)),
    subscores,
    counts: {
      posts: input.posts.length,
      verified: real.length,
      tickerOnly: input.posts.length - real.length,
      good,
      shill,
      spam,
      fomoCount: input.fomo.count,
      fomoAuthors: input.fomo.authors,
      fomoLikes: input.fomo.likes,
      fomoBeforeLock: input.fomo.beforeLock,
    },
  };
}
