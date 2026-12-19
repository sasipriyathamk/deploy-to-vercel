/** Display-only social research. These types never feed confidence, locks, Intel or alerts. */

import type { NarrativeReport } from "./narrative";

export type PostPlatform = "x" | "telegram" | "reddit" | "youtube" | "tiktok";
export type PostClass = "good" | "shill" | "spam";
export type LinkMatch = "match" | "mismatch" | "unknown" | "empty" | "none" | "unreadable";
export type SourceState = "ok" | "skipped" | "error";

export type RawPost = {
  platform: PostPlatform;
  id: string;
  url: string | null;
  author: string;
  followers: number | null;
  text: string;
  publishedAt: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  quotes: number | null;
  views: number | null;
  tickerOnly: boolean;
};

export type JudgedPost = RawPost & {
  cls: PostClass;
  weight: number;
  engagement: number | null;
};

export type SocialSubscores = {
  velocity: number;
  reach: number;
  quality: number;
  spread: number;
  fomo: number;
  spamPenalty: number;
  profilePenalty: number;
};

export type SocialCounts = {
  posts: number;
  verified: number;
  tickerOnly: number;
  good: number;
  shill: number;
  spam: number;
  fomoCount: number;
  fomoAuthors: number;
  fomoLikes: number;
  fomoBeforeLock: number;
};

export type SocialStory = {
  crowd: string;
  narratives: string[];
  redFlags: string[];
  shilling: string;
  backing: string;
  fomoAgreement: string;
};

export type SourceNote = { source: string; state: SourceState; detail: string };

export type SocialPostView = {
  platform: PostPlatform;
  url: string | null;
  author: string | null;
  followers: number | null;
  text: string;
  publishedAt: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  views: number | null;
  cls: PostClass;
  tickerOnly: boolean;
  weight: number;
};

export type SocialProfileView = {
  kind: "x" | "telegram" | "website";
  handle: string | null;
  url: string | null;
  followers: number | null;
  bio: string | null;
  joinedAt: number | null;
  usernameChanges: number | null;
  verified: boolean | null;
  country: string | null;
  linkMatch: LinkMatch;
  redFlags: string[];
  error: string | null;
};

export type AuthorRollup = {
  author: string;
  platform: PostPlatform;
  cls: PostClass;
  weight: number;
  followers: number | null;
  posts: number;
};

export type SocialReportView = {
  id: number;
  mint: string;
  fetchedAt: number;
  heat: number;
  subscores: SocialSubscores;
  previous: { heat: number; subscores: SocialSubscores; fetchedAt: number } | null;
  counts: SocialCounts;
  story: SocialStory | null;
  aiError: string | null;
  monidCostUsd: number | null;
  aiCostUsd: number | null;
  sources: SourceNote[];
  timing: { lockAt: number | null; firstRealAt: number | null };
  posts: SocialPostView[];
  profiles: SocialProfileView[];
  authors: AuthorRollup[];
  narrative?: NarrativeReport | null;
};

export const DAILY_FETCH_CAP = 100;
export const COOLDOWN_MINUTES = 10;

/** List prices from the Monid catalog (Dec 2026). A failed crawl4ai call is free; X search is billed per completed page. */
export const MONID_LIST_PRICES = {
  xSearch: 0.00039,
  userAbout: 0.000806,
  xProfile: 0.00014,
  xTweets: 0.00013,
  tgPosts: 0.00015,
  tgSearch: 0.000556,
} as const;

/** Upper bound when both X searches and every linked-profile call respond. Reddit, YouTube and TikTok use the free search. */
export const MONID_FETCH_CEILING_USD =
  (MONID_LIST_PRICES.xSearch + 0.001) * 2 +
  MONID_LIST_PRICES.userAbout +
  MONID_LIST_PRICES.xProfile +
  MONID_LIST_PRICES.xTweets +
  MONID_LIST_PRICES.tgPosts +
  MONID_LIST_PRICES.tgSearch;
