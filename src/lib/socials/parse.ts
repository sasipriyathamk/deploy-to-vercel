/**
 * Pure parsers for free DexScreener CTO / paid-order / social payloads.
 * Display only: nothing here is a score input.
 *
 * Payer identity: /orders/v1 returns type, status and paymentTimestamp only.
 * There is no wallet, no tx signature, and no payer field. Dex profile / CTO / ad
 * payments are typically card or otherwise off-chain, so the paying wallet is not
 * discoverable from free APIs.
 */

export const PAYER_NOTE =
  "DexScreener does not publish the paying wallet on its free APIs. Orders include a payment time but no transaction or wallet, and profile/CTO/ad payments are often made by card off-chain.";

export type DexOrder = {
  type: string;
  status: string | null;
  paymentTimestamp: number | null;
  paidAtIst: string | null;
};

export type DexBoost = {
  id: string | null;
  amount: number | null;
  paymentTimestamp: number | null;
  paidAtIst: string | null;
};

export type SocialLinks = {
  twitterHandle: string | null;
  twitterUrl: string | null;
  telegram: string | null;
  website: string | null;
};

export type SocialSources = Partial<Record<"twitter" | "telegram" | "website" | "dex_paid" | "cto", string>>;

export type ListHit = SocialLinks & {
  mint: string;
  kind: "profile" | "cto" | "boost" | "ad";
  cto: boolean;
  ctoAt: number | null;
  description: string | null;
  paid: boolean;
};

export type ParsedOrders = {
  orders: DexOrder[];
  boosts: DexBoost[];
  dexPaid: boolean;
  cto: boolean;
  ctoAt: number | null;
};

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Solana base58 mint, 32-44 chars. */
export const isSolMint = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);

const SKIP_HANDLES = new Set(["status", "i", "intent", "share", "home", "search", "hashtag", "explore", "compose"]);

/** Extract an X/Twitter handle from a URL, @handle, or bare handle. */
export function twitterHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  const path = t.match(/(?:(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/)(?:@)?([A-Za-z0-9_]{1,15})(?:[/?#]|$)/i);
  if (path && !SKIP_HANDLES.has(path[1].toLowerCase())) return path[1];
  const bare = t.replace(/^@/, "");
  if (/^[A-Za-z0-9_]{1,15}$/.test(bare) && !SKIP_HANDLES.has(bare.toLowerCase())) return bare;
  return null;
}

export function twitterUrl(raw: string | null | undefined): string | null {
  const h = twitterHandle(raw);
  return h ? `https://x.com/${h}` : null;
}

/** Milliseconds or seconds → epoch ms. */
export function paymentMs(v: unknown): number | null {
  const n = num(v);
  if (n == null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

export function istStamp(ms: number | null): string | null {
  if (ms == null) return null;
  return (
    new Date(ms).toLocaleString("en-IN", {
      timeZone: "Asia/Calcutta",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }) + " IST"
  );
}

export function linksFrom(raw: unknown): SocialLinks {
  const out: SocialLinks = { twitterHandle: null, twitterUrl: null, telegram: null, website: null };
  const items = Array.isArray(raw) ? raw : [];
  for (const item of items) {
    const r = obj(item);
    const url = str(r.url);
    if (!url) continue;
    const typ = `${str(r.type) ?? ""} ${str(r.label) ?? ""}`.toLowerCase();
    if (!out.twitterHandle && (typ.includes("twitter") || typ === "x" || typ.split(/\s+/).includes("x") || /(?:^|\/\/|\.)(?:x|twitter)\.com(?:\/|$)/i.test(url))) {
      out.twitterHandle = twitterHandle(url);
      out.twitterUrl = twitterUrl(url);
    } else if (!out.telegram && (typ.includes("telegram") || typ.includes("t.me") || /t\.me\//i.test(url))) {
      out.telegram = url.startsWith("http") ? url : `https://t.me/${url.replace(/^@/, "")}`;
    } else if (!out.website && (typ.includes("website") || typ.includes("docs") || typ.includes("web") || /^https?:/i.test(url))) {
      if (!/(?:^|\/\/|\.)(?:x|twitter)\.com(?:\/|$)|(?:t\.me|telegram)/i.test(url)) out.website = url;
    }
  }
  return out;
}

function orderOf(raw: unknown): DexOrder | null {
  const r = obj(raw);
  const type = str(r.type);
  if (!type) return null;
  const ts = paymentMs(r.paymentTimestamp);
  return { type, status: str(r.status), paymentTimestamp: ts, paidAtIst: istStamp(ts) };
}

function boostOf(raw: unknown): DexBoost {
  const r = obj(raw);
  const ts = paymentMs(r.paymentTimestamp);
  return { id: str(r.id), amount: num(r.amount), paymentTimestamp: ts, paidAtIst: istStamp(ts) };
}

const PAID_TYPES = new Set(["tokenprofile", "tokenad", "trendingbarad", "communitytakeover"]);

/** /orders/v1/solana/{mint} body: { orders, boosts } or a bare orders array. */
export function parseOrders(body: unknown): ParsedOrders {
  const r = obj(body);
  const orderRaw = Array.isArray(r.orders) ? r.orders : Array.isArray(body) ? body : [];
  const boostRaw = Array.isArray(r.boosts) ? r.boosts : [];
  const orders = orderRaw.map(orderOf).filter((o): o is DexOrder => o != null);
  const boosts = boostRaw.map(boostOf);
  const approved = (o: DexOrder) => (o.status ?? "approved").toLowerCase() !== "rejected";
  const ctoOrders = orders.filter((o) => o.type.toLowerCase() === "communitytakeover" && approved(o));
  const dexPaid =
    boosts.length > 0 ||
    orders.some((o) => approved(o) && PAID_TYPES.has(o.type.toLowerCase()));
  const ctoAt = ctoOrders.map((o) => o.paymentTimestamp).filter((n): n is number => n != null).sort((a, b) => a - b)[0] ?? null;
  return { orders, boosts, dexPaid, cto: ctoOrders.length > 0, ctoAt };
}

function dateMs(v: unknown): number | null {
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return paymentMs(v);
}

/** Latest list endpoints: token-profiles, community-takeovers, token-boosts, ads. Solana only. */
export function parseDexListPayload(body: unknown, kind: ListHit["kind"]): ListHit[] {
  const items = Array.isArray(body) ? body : [];
  const out: ListHit[] = [];
  for (const raw of items) {
    const r = obj(raw);
    if (String(r.chainId ?? "").toLowerCase() !== "solana" || !isSolMint(r.tokenAddress)) continue;
    const links = linksFrom(r.links);
    const ctoAt = dateMs(r.claimDate ?? r.date);
    const flagged = r.cto === true || kind === "cto";
    out.push({
      mint: r.tokenAddress,
      kind,
      cto: flagged,
      ctoAt: flagged ? ctoAt : null,
      description: str(r.description),
      paid: kind === "profile" || kind === "boost" || kind === "ad" || kind === "cto",
      ...links,
    });
  }
  return out;
}

export function mergeLinks(base: SocialLinks, extra: SocialLinks): SocialLinks {
  return {
    twitterHandle: base.twitterHandle ?? extra.twitterHandle,
    twitterUrl: base.twitterUrl ?? extra.twitterUrl ?? twitterUrl(base.twitterHandle ?? extra.twitterHandle),
    telegram: base.telegram ?? extra.telegram,
    website: base.website ?? extra.website,
  };
}

export function linksFromCacheSocials(socials: { twitter?: string | null; telegram?: string | null; website?: string | null } | null | undefined): SocialLinks {
  if (!socials) return { twitterHandle: null, twitterUrl: null, telegram: null, website: null };
  return {
    twitterHandle: twitterHandle(socials.twitter),
    twitterUrl: twitterUrl(socials.twitter),
    telegram: str(socials.telegram),
    website: str(socials.website),
  };
}
