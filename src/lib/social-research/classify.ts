/**
 * Dedupe and classify posts. Display only.
 *
 * Spam: a look-alike vote / live / claim domain, the same template from three or more accounts,
 * zero engagement with 1,000+ followers, or a burst from one account.
 * Shill: an "I called it at Nx" post from an account with 5,000+ followers, or the same line copied by two accounts.
 * Weight: log10(1 + followers) × engagement rate, capped at a rate of 1. Zero engagement weighs 0.
 */
import type { JudgedPost, PostClass, RawPost, AuthorRollup, PostPlatform } from "./types";

const KNOWN_SCAM_HOSTS = ["punnip-live.top", "mcapcomnvote.top", "comactivgmgn.top", "pumq-lives.top"];
const ALLOW_HOSTS = [
  "x.com", "twitter.com", "t.co", "t.me", "telegram.me", "telegram.org",
  "reddit.com", "youtu.be", "youtube.com", "tiktok.com",
  "pump.fun", "dexscreener.com", "birdeye.so", "solscan.io", "gmgn.ai",
  "jup.ag", "jupiter.ag", "fomo.family", "github.com", "medium.com",
];
const CHEAP_TLDS = new Set(["top", "xyz", "click", "live", "shop", "cfd", "lol", "icu", "buzz", "rest", "sbs", "quest", "cyou"]);
const CLASS_RANK: Record<PostClass, number> = { good: 0, shill: 1, spam: 2 };

export function textKey(text: string, mint: string): string {
  const stripped = mint ? text.split(mint).join(" ") : text;
  return stripped
    .replace(/https?:\/\/\S+/gi, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function engagementOf(post: Pick<RawPost, "likes" | "replies" | "reposts" | "quotes">): number | null {
  const parts = [post.likes, post.replies, post.reposts, post.quotes];
  if (parts.every((part) => part == null)) return null;
  return parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
}

/** log10(followers) × engagement/followers. Missing followers or zero engagement weigh 0. */
export function postWeight(followers: number | null, engagement: number | null): number {
  const base = followers ?? 0;
  if (base <= 0 || engagement == null || engagement <= 0) return 0;
  const rate = Math.min(1, engagement / base);
  return Math.round(Math.log10(1 + base) * rate * 1000) / 1000;
}

function hostAllowed(host: string): boolean {
  return ALLOW_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export function isScamHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!normalized || normalized.includes(" ")) return false;
  if (KNOWN_SCAM_HOSTS.includes(normalized)) return true;
  if (hostAllowed(normalized)) return false;
  const labels = normalized.split(".");
  const name = labels.slice(0, -1).join(".");
  if (/gmgn|pumq|punnip|mcapvote|mcapcomn|comactiv/.test(name)) return true;
  const tld = labels.at(-1) ?? "";
  return CHEAP_TLDS.has(tld) && /(vote|live|claim|stream|airdrop)/.test(name);
}

export function hasScamLink(text: string): boolean {
  const lower = text.toLowerCase();
  if (KNOWN_SCAM_HOSTS.some((host) => lower.includes(host))) return true;
  const urls = text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  for (const raw of urls) {
    try {
      if (isScamHost(new URL(raw).hostname)) return true;
    } catch {
      /* skip a broken url */
    }
  }
  const bare = lower.match(/\b[a-z0-9][a-z0-9-]{0,48}(?:\.[a-z0-9][a-z0-9-]{0,48})+\b/g) ?? [];
  return bare.some((host) => isScamHost(host));
}

/** "I called this at 170x" and the same shape with a different name. */
export function isShillText(text: string): boolean {
  return /\bcalled\b[\s\S]{0,80}?\bat\b[\s\S]{0,40}?\d+\s*x\b/i.test(text);
}

export function stripUnknownLinks(text: string, allowed: ReadonlySet<string>): string {
  return text
    .replace(/https?:\/\/[^\s)<>\]]+/g, (url) => {
      const clean = url.replace(/[.,]+$/, "");
      return allowed.has(url) || allowed.has(clean) ? url : "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +\n/g, "\n")
    .trim();
}

function authorKey(post: Pick<RawPost, "platform" | "author">): string {
  const author = post.author.trim().toLowerCase().replace(/^@/, "");
  return author ? `${post.platform}:${author}` : "";
}

function prefer(next: RawPost, prev: RawPost): boolean {
  if (next.tickerOnly !== prev.tickerOnly) return !next.tickerOnly;
  const nextEngagement = engagementOf(next) ?? -1;
  const prevEngagement = engagementOf(prev) ?? -1;
  if (nextEngagement !== prevEngagement) return nextEngagement > prevEngagement;
  return Boolean(next.url) && !prev.url;
}

export function dedupePosts(posts: RawPost[], mint: string): RawPost[] {
  const byId = new Map<string, RawPost>();
  const loose: RawPost[] = [];
  for (const post of posts) {
    const key = post.id ? `${post.platform}:${post.id}` : post.url ? `${post.platform}:url:${post.url}` : "";
    if (!key) {
      loose.push(post);
      continue;
    }
    const prev = byId.get(key);
    if (!prev || prefer(post, prev)) byId.set(key, post);
  }
  const out: RawPost[] = [];
  const byText = new Map<string, number>();
  for (const post of [...byId.values(), ...loose]) {
    const key = textKey(post.text, mint);
    const author = authorKey(post);
    // The same account repeating itself collapses. The same words from different accounts stay, so a template can be seen.
    if (key.length < 20 || !author) {
      out.push(post);
      continue;
    }
    const bucket = `${author}:${key}`;
    const index = byText.get(bucket);
    if (index == null) {
      byText.set(bucket, out.length);
      out.push(post);
      continue;
    }
    if (prefer(post, out[index]!)) out[index] = post;
  }
  return out;
}

function authorsOf(posts: RawPost[]): Set<string> {
  return new Set(posts.map(authorKey).filter(Boolean));
}

export function judgePosts(posts: RawPost[], mint: string): JudgedPost[] {
  const judged: JudgedPost[] = dedupePosts(posts, mint).map((post) => {
    const engagement = engagementOf(post);
    let cls: PostClass = "good";
    if (hasScamLink(post.text)) cls = "spam";
    else if (post.followers != null && post.followers >= 1_000 && engagement === 0) cls = "spam";
    else if (isShillText(post.text) && (post.followers ?? 0) >= 5_000) cls = "shill";
    return { ...post, engagement, cls, weight: 0 };
  });

  const groups = new Map<string, JudgedPost[]>();
  for (const post of judged) {
    const key = textKey(post.text, mint);
    if (key.length < 24) continue;
    const list = groups.get(key) ?? [];
    list.push(post);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    const authors = authorsOf(list);
    const copiedShill = list.every((post) => isShillText(post.text));
    if (copiedShill && authors.size >= 2) {
      for (const post of list) if (post.cls !== "spam") post.cls = "shill";
    } else if (!copiedShill && authors.size >= 3) {
      for (const post of list) post.cls = "spam";
    }
  }

  const byAuthor = new Map<string, JudgedPost[]>();
  for (const post of judged) {
    const key = authorKey(post);
    if (!key) continue;
    const list = byAuthor.get(key) ?? [];
    list.push(post);
    byAuthor.set(key, list);
  }
  for (const list of byAuthor.values()) {
    if (list.length >= 4) {
      for (const post of list) post.cls = "spam";
      continue;
    }
    const dated = list.filter((post) => post.publishedAt != null).sort((a, b) => a.publishedAt! - b.publishedAt!);
    for (let i = 0; i < dated.length; i += 1) {
      const start = dated[i]!.publishedAt!;
      const window = dated.filter((post) => post.publishedAt! >= start && post.publishedAt! - start <= 10 * 60_000);
      if (window.length >= 3) for (const post of window) post.cls = "spam";
    }
  }

  for (const post of judged) post.weight = postWeight(post.followers, post.engagement);
  return judged;
}

export function rollupAuthors(posts: JudgedPost[]): AuthorRollup[] {
  const map = new Map<string, AuthorRollup>();
  for (const post of posts) {
    const author = post.author.trim().replace(/^@/, "");
    if (!author) continue;
    const key = `${post.platform}:${author.toLowerCase()}`;
    const current = map.get(key);
    if (!current) {
      map.set(key, { author, platform: post.platform, cls: post.cls, weight: post.weight, followers: post.followers, posts: 1 });
      continue;
    }
    current.posts += 1;
    current.weight = Math.round((current.weight + post.weight) * 1000) / 1000;
    if ((post.followers ?? -1) > (current.followers ?? -1)) current.followers = post.followers;
    if (CLASS_RANK[post.cls] > CLASS_RANK[current.cls]) current.cls = post.cls;
  }
  return [...map.values()].sort((a, b) => b.weight - a.weight || (b.followers ?? 0) - (a.followers ?? 0) || b.posts - a.posts);
}

export function topAuthors(posts: JudgedPost[], cls: PostClass, limit = 5): AuthorRollup[] {
  return rollupAuthors(posts).filter((author) => author.cls === cls).slice(0, limit);
}

export function platformOf(value: string): PostPlatform | null {
  if (value === "x" || value === "telegram" || value === "reddit" || value === "youtube" || value === "tiktok") return value;
  return null;
}
