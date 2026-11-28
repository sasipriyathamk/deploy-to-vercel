/**
 * On-click Smart / KOL wallet lists from GMGN GET /v1/market/token_top_holders.
 * Counts (smartDegen / renowned) are already on the token; addresses are not,
 * so this is a cheap cached fetch (15 min, stored in gmgn_state). Win rate is not in the holders
 * payload, so we only return the address and a display name when GMGN has one.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { countProviderCalls } from "@/lib/db/repo";
import { asRows } from "@/lib/db/rows";
import { isSolanaAddress } from "@/lib/logic/address";
import { exceedsMaxMcap } from "@/lib/market-bands";
import { GmgnError, HOURLY_CAP, getState, setState, gmgnGet } from "@/lib/gmgn/step";

export const WALLET_LIST_CACHE_MS = 15 * 60_000;
/** Leave headroom for the poll cron's GMGN enrich/list work. */
export const WALLET_LIST_RESERVE = 20;
export const WALLET_LIST_LIMIT = 50;
export const WALLET_LIST_SOURCE = "gmgn_token_top_holders" as const;

export type TaggedWallet = {
  address: string;
  name: string | null;
  winRate: number | null;
  /** GMGN tagged this holder bluechip_owner. */
  bc?: boolean;
};

export type WalletLists = {
  mint: string;
  source: typeof WALLET_LIST_SOURCE;
  cached: boolean;
  fetchedAt: string | null;
  smart: TaggedWallet[];
  kol: TaggedWallet[];
  note?: string;
};

type CacheRow = { smart: unknown; kol: unknown; fetched_at: unknown };

export function parseWalletList(data: unknown): TaggedWallet[] {
  const raw = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  const list = Array.isArray(data) ? data : Array.isArray(raw?.list) ? raw.list : [];
  const out: TaggedWallet[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const address = typeof row.address === "string" ? row.address.trim() : "";
    if (!address || !isSolanaAddress(address) || seen.has(address)) continue;
    seen.add(address);
    const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : null;
    const tags = [row.tags, row.maker_token_tags].flatMap((t) => (Array.isArray(t) ? t : []));
    out.push({ address, name, winRate: null, ...(tags.includes("bluechip_owner") ? { bc: true } : {}) });
  }
  return out;
}

function asWallets(value: unknown): TaggedWallet[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    const address = typeof row.address === "string" ? row.address.trim() : "";
    if (!address) return [];
    return [{
      address,
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim() : null,
      winRate: null,
      ...(row.bc === true ? { bc: true } : {}),
    }];
  });
}

function fromCache(mint: string, row: CacheRow, cached: boolean, note?: string): WalletLists {
  return {
    mint,
    source: WALLET_LIST_SOURCE,
    cached,
    fetchedAt: row.fetched_at ? new Date(row.fetched_at as string).toISOString() : null,
    smart: asWallets(row.smart),
    kol: asWallets(row.kol),
    note,
  };
}

function cacheKey(mint: string): string {
  return `wallets:${mint}`;
}

async function readCache(db: AppDb, mint: string): Promise<CacheRow | null> {
  const raw = await getState(db, cacheKey(mint));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { smart?: unknown; kol?: unknown; fetchedAt?: unknown; fetched_at?: unknown };
    return { smart: parsed.smart, kol: parsed.kol, fetched_at: parsed.fetchedAt ?? parsed.fetched_at };
  } catch {
    return null;
  }
}

async function writeCache(db: AppDb, mint: string, smart: TaggedWallet[], kol: TaggedWallet[]): Promise<Date> {
  const now = new Date();
  await setState(db, cacheKey(mint), JSON.stringify({ smart, kol, fetchedAt: now.toISOString() }));
  return now;
}

async function remainingBudget(db: AppDb): Promise<number> {
  const used = await countProviderCalls(db, "gmgn", new Date(Date.now() - 3_600_000));
  return HOURLY_CAP - used;
}

/** Prefer a user-edited smart/KOL/BC label over the GMGN display name. */
export async function overlayWalletLabels(db: AppDb, lists: WalletLists): Promise<WalletLists> {
  const addresses = [...lists.smart, ...lists.kol].map((w) => w.address);
  if (!addresses.length) return lists;
  const rows = asRows<{ address: string; label: string }>(await db.execute(sql`
    SELECT address, label FROM smart_wallets
    WHERE address IN (${sql.join(addresses.map((a) => sql`${a}`), sql`, `)})
      AND label IS NOT NULL AND btrim(label) <> ''`));
  if (!rows.length) return lists;
  const names = new Map(rows.map((r) => [r.address, r.label.trim()]));
  const apply = (w: TaggedWallet): TaggedWallet => names.has(w.address) ? { ...w, name: names.get(w.address)! } : w;
  return { ...lists, smart: lists.smart.map(apply), kol: lists.kol.map(apply) };
}

export async function getTokenWallets(db: AppDb, mint: string): Promise<WalletLists> {
  const cached = await readCache(db, mint);
  const fresh = cached?.fetched_at && Date.now() - new Date(cached.fetched_at as string).getTime() < WALLET_LIST_CACHE_MS;
  if (cached && fresh) return overlayWalletLabels(db, fromCache(mint, cached, true));

  const mcapRows = asRows<{ last_mcap_usd: unknown; entry_mcap_usd: unknown; first_alert_mcap_usd: unknown }>(
    await db.execute(sql`
      SELECT last_mcap_usd, entry_mcap_usd, first_alert_mcap_usd FROM tokens WHERE mint = ${mint}`),
  );
  const m = mcapRows[0];
  if (m && exceedsMaxMcap(Number(m.last_mcap_usd), Number(m.entry_mcap_usd), Number(m.first_alert_mcap_usd))) {
    return overlayWalletLabels(db, {
      mint,
      source: WALLET_LIST_SOURCE,
      cached: Boolean(cached),
      fetchedAt: cached?.fetched_at ? new Date(cached.fetched_at as string).toISOString() : null,
      smart: cached ? asWallets(cached.smart) : [],
      kol: cached ? asWallets(cached.kol) : [],
      note: "Token is over the $50M market-cap cap.",
    });
  }

  const key = process.env.GMGN_API_KEY?.trim();
  if (!key) {
    return overlayWalletLabels(db, cached
      ? fromCache(mint, cached, true, "Showing last cached list (no GMGN key).")
      : { mint, source: WALLET_LIST_SOURCE, cached: false, fetchedAt: null, smart: [], kol: [], note: "GMGN key is not configured." });
  }

  const pausedUntil = Number(await getState(db, "paused_until"));
  const paused = Number.isFinite(pausedUntil) && pausedUntil > Date.now();
  const budget = await remainingBudget(db);
  if (paused || budget < 2 + WALLET_LIST_RESERVE) {
    const reason = paused ? "GMGN is paused after a rate limit." : "GMGN hourly budget is reserved for scoring.";
    return overlayWalletLabels(db, cached ? fromCache(mint, cached, true, `${reason} Showing last cached list.`) : {
      mint, source: WALLET_LIST_SOURCE, cached: false, fetchedAt: null, smart: [], kol: [], note: reason,
    });
  }

  const query = (tag: string) => gmgnGet(db, key, "/v1/market/token_top_holders", {
    chain: "sol",
    address: mint,
    tag,
    order_by: "amount_percentage",
    direction: "desc",
    limit: String(WALLET_LIST_LIMIT),
  });

  // Sequential with a short gap: two parallel calls tripped GMGN's per-second limit.
  const settle = <T,>(p: Promise<T>): Promise<PromiseSettledResult<T>> =>
    p.then((value) => ({ status: "fulfilled" as const, value }), (reason) => ({ status: "rejected" as const, reason }));
  const smartRes = await settle(query("smart_degen"));
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  const kolRes = await settle(query("renowned"));
  const notes: string[] = [];
  let smart = cached ? asWallets(cached.smart) : [];
  let kol = cached ? asWallets(cached.kol) : [];
  if (smartRes.status === "fulfilled") smart = parseWalletList(smartRes.value);
  else {
    const err = smartRes.reason;
    if (err instanceof GmgnError && err.status === 429) notes.push("GMGN rate-limited the smart-money list.");
    else notes.push("Could not refresh smart-money wallets.");
  }
  if (kolRes.status === "fulfilled") kol = parseWalletList(kolRes.value);
  else {
    const err = kolRes.reason;
    if (err instanceof GmgnError && err.status === 429) notes.push("GMGN rate-limited the KOL list.");
    else notes.push("Could not refresh KOL wallets.");
  }

  const fetchedOk = smartRes.status === "fulfilled" || kolRes.status === "fulfilled";
  let fetchedAt = cached?.fetched_at ? new Date(cached.fetched_at as string) : null;
  // Only cache a complete pull, so a rate-limited half doesn't stick for 15 minutes.
  const fetchedAll = smartRes.status === "fulfilled" && kolRes.status === "fulfilled";
  if (fetchedAll) fetchedAt = await writeCache(db, mint, smart, kol);
  else if (fetchedOk) fetchedAt = new Date();

  return overlayWalletLabels(db, {
    mint,
    source: WALLET_LIST_SOURCE,
    cached: !fetchedOk,
    fetchedAt: fetchedAt ? fetchedAt.toISOString() : null,
    smart,
    kol,
    note: notes.length ? notes.join(" ") : undefined,
  });
}
