/** Linked X / Telegram / site checks. A link matches when the page or posts name the mint, the ticker, or the token name. */

const PRIVATE_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+)$/i;

export type ProjectRef = { mint: string; name: string | null; symbol: string | null; handle: string | null };

function escapeReg(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function tickerQuery(symbol: string | null | undefined): string | null {
  const cleaned = symbol?.trim().replace(/^\$/, "").replace(/[^A-Za-z0-9]/g, "") ?? "";
  if (cleaned.length < 2 || cleaned.length > 15) return null;
  return `$${cleaned}`;
}

/** Crowd posts are verified by the mint, the token name, or the linked X handle. The ticker alone is not enough. */
export function crowdVerified(text: string, project: ProjectRef): boolean {
  if (project.mint && text.includes(project.mint)) return true;
  const handle = project.handle?.replace(/^@/, "") ?? "";
  if (handle && new RegExp(`(^|[^A-Za-z0-9_])@?${escapeReg(handle)}([^A-Za-z0-9_]|$)`, "i").test(text)) return true;
  const name = project.name?.trim() ?? "";
  if (name.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeReg(name)}([^\\p{L}\\p{N}]|$)`, "iu").test(text)) return true;
  return false;
}

/** The project's own site, bio or channel may match on the ticker as well as the mint and name. */
export function linkReferenced(text: string, project: ProjectRef): boolean {
  if (crowdVerified(text, project)) return true;
  const symbol = project.symbol?.trim().replace(/^\$/, "") ?? "";
  if (symbol.length < 2) return false;
  return new RegExp(`(^|[^A-Za-z0-9])\\$?${escapeReg(symbol)}([^A-Za-z0-9]|$)`, "i").test(text);
}

export function telegramChannel(raw: string | null | undefined): { channel: string | null; unreadable: boolean } {
  if (!raw?.trim()) return { channel: null, unreadable: false };
  const text = raw.trim();
  if (/t\.me\/(\+|joinchat\b)/i.test(text)) return { channel: null, unreadable: true };
  const match = text.match(/(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})(?:[/?#]|$)/i);
  if (match) return { channel: match[1]!, unreadable: false };
  const bare = text.replace(/^@/, "");
  if (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(bare)) return { channel: bare, unreadable: false };
  return { channel: null, unreadable: true };
}

export function publicHttps(raw: string | null | undefined): string | null {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (PRIVATE_HOST.test(url.hostname) || url.hostname.endsWith(".local") || url.hostname.endsWith(".internal")) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export async function readPublicPage(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const href = publicHttps(url);
  if (!href) return null;
  try {
    const response = await fetchImpl(href, {
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: { accept: "text/html,text/plain" },
      cache: "no-store",
    });
    if (response.status < 200 || response.status >= 300) return null;
    const text = (await response.text()).slice(0, 80_000);
    return text.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
  } catch {
    return null;
  }
}

/** 1,000+ followers and at least three original posts with known, zero engagement. */
export function engagementMismatch(followers: number | null, tweets: { retweet: boolean; engagement: number | null }[]): boolean {
  if (followers == null || followers < 1_000) return false;
  const original = tweets.filter((tweet) => !tweet.retweet && tweet.engagement != null);
  if (original.length < 3) return false;
  return original.reduce((sum, tweet) => sum + (tweet.engagement ?? 0), 0) === 0;
}
