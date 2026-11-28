import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { countProviderCalls } from "@/lib/db/repo";
import { GmgnError, HOURLY_CAP, getState, gmgnGet, setState } from "@/lib/gmgn/step";
import { getTokenWallets, parseWalletList, type TaggedWallet } from "@/lib/gmgn/wallets";
import { HttpError } from "@/lib/http";
import { normalizeAddress, requireLabel } from "@/lib/wallets/manage";

/**
 * Hourly smart-wallet scan. Collects SM/KOL addresses from cached and a few fresh token holder
 * pulls, then refreshes 7d/30d GMGN wallet_stats for the stalest wallets. Leaves RESERVE calls of
 * the shared hourly cap for token scoring; stops on the first 429.
 */
const TOKENS_PER_RUN = 5; // 3 calls each (smart + kol + bluechip_owner)
const MAX_WALLETS_PER_RUN = 25; // 2 calls each (7d + 30d)
const RESERVE = 45;
const STATS_GAP_MS = 2_600;
const HOLDER_GAP_MS = 2_600; // token_top_holders is weight 5 = the whole bucket // wallet_stats is weight 3 of a 5-weight bucket
const RESCAN_TOKEN_MS = 3 * 3_600_000;
const STATS_TTL_H = 6;
const DEADLINE_MS = 240_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const int = (v: unknown) => { const n = num(v); return n == null ? null : Math.round(n); };

type Label = "smart" | "kol" | "bc";
type Seen = { address: string; name: string | null; source: Label; mint: string; bc?: boolean };

async function budgetLeft(db: AppDb): Promise<number> {
  const used = await countProviderCalls(db, "gmgn", new Date(Date.now() - 3_600_000));
  return HOURLY_CAP - RESERVE - used;
}

async function paused(db: AppDb): Promise<boolean> {
  const until = Number(await getState(db, "paused_until"));
  return Number.isFinite(until) && until > Date.now();
}

async function upsertSeen(db: AppDb, seen: Seen[]): Promise<number> {
  if (!seen.length) return 0;
  const byAddr = new Map<string, { address: string; name: string | null; source: string; labels: string[]; mints: string[] }>();
  const rank = (l: string) => (l === "kol" ? 3 : l === "smart" ? 2 : 1);
  for (const s of seen) {
    const cur = byAddr.get(s.address) ?? { address: s.address, name: null, source: s.source, labels: [], mints: [] };
    if (s.name && !cur.name) cur.name = s.name;
    if (rank(s.source) > rank(cur.source)) cur.source = s.source;
    for (const l of [s.source, ...(s.bc ? ["bc"] : [])]) if (!cur.labels.includes(l)) cur.labels.push(l);
    if (!cur.mints.includes(s.mint)) cur.mints.push(s.mint);
    byAddr.set(s.address, cur);
  }
  const rows = JSON.stringify([...byAddr.values()]);
  await db.execute(sql`
    INSERT INTO smart_wallets AS w (address, name, source, labels, seen_mints, seen_token_count)
    SELECT v.address, NULLIF(v.name, ''), v.source,
      ARRAY(SELECT jsonb_array_elements_text(v.labels)),
      ARRAY(SELECT jsonb_array_elements_text(v.mints)), jsonb_array_length(v.mints)
    FROM jsonb_to_recordset(${rows}::jsonb) AS v(address text, name text, source text, labels jsonb, mints jsonb)
    ON CONFLICT (address) DO UPDATE SET
      name = COALESCE(w.name, EXCLUDED.name),
      source = CASE WHEN EXCLUDED.source = 'kol' OR w.source = 'kol' THEN 'kol'
        WHEN EXCLUDED.source = 'smart' OR w.source = 'smart' THEN 'smart' ELSE w.source END,
      labels = ARRAY(SELECT DISTINCT unnest(w.labels || EXCLUDED.labels)),
      last_seen = now(),
      seen_mints = (SELECT ARRAY(SELECT DISTINCT unnest(w.seen_mints || EXCLUDED.seen_mints) LIMIT 200)),
      seen_token_count = (SELECT count(DISTINCT m)::int FROM unnest(w.seen_mints || EXCLUDED.seen_mints) m)`);
  return byAddr.size;
}

function fromLists(mint: string, smart: TaggedWallet[], kol: TaggedWallet[], bc: TaggedWallet[] = []): Seen[] {
  const map = (list: TaggedWallet[], source: Label): Seen[] => list.map((w) => ({ address: w.address, name: w.name, source, mint, bc: source === "bc" || w.bc === true }));
  return [...map(smart, "smart"), ...map(kol, "kol"), ...map(bc, "bc")];
}

const BC_KEY = (mint: string) => `bcwallets:${mint}`;

/** One extra holder pull per token: GMGN's bluechip_owner tag. Cached in gmgn_state. */
async function pullBc(db: AppDb, key: string, mint: string): Promise<TaggedWallet[] | null> {
  try {
    const data = await gmgnGet(db, key, "/v1/market/token_top_holders", {
      chain: "sol", address: mint, tag: "bluechip_owner", order_by: "amount_percentage", direction: "desc", limit: "50",
    });
    const list = parseWalletList(data).map((w) => ({ ...w, bc: true }));
    await setState(db, BC_KEY(mint), JSON.stringify({ bc: list, fetchedAt: new Date().toISOString() }));
    return list;
  } catch (error) {
    if (error instanceof GmgnError && error.status === 429 && error.resetAt) {
      await setState(db, "paused_until", String(Math.max(error.resetAt, Date.now() + 5_000))).catch(() => undefined);
    }
    return null;
  }
}

type Period = { winrate: number | null; profit: number | null; pnl: number | null; buys: number | null; sells: number | null; tokens: number | null; hold: number | null; name: string | null; twitter: string | null; tags: string[] };

function parseStats(d: Record<string, unknown>): Period {
  const p = (d.pnl_stat ?? {}) as Record<string, unknown>;
  const c = (d.common ?? {}) as Record<string, unknown>;
  const wr = num(p.winrate);
  return {
    winrate: wr == null ? null : wr,
    profit: num(d.realized_profit),
    pnl: num(d.realized_profit_pnl),
    buys: int(d.buy),
    sells: int(d.sell),
    tokens: int(p.token_num),
    hold: num(p.avg_holding_period),
    name: typeof c.name === "string" && c.name.trim() ? c.name.trim() : null,
    twitter: typeof c.twitter_username === "string" && c.twitter_username.trim() ? c.twitter_username.trim() : null,
    tags: Array.isArray(c.tags) ? c.tags.filter((t): t is string => typeof t === "string" && !t.startsWith("gmgn")) : [],
  };
}

export async function runWalletScan(db: AppDb) {
  const started = Date.now();
  const key = process.env.GMGN_API_KEY?.trim();
  const out = { cachedLists: 0, freshTokens: 0, walletsSeen: 0, statsRefreshed: 0, statsFailed: 0, gmgnCalls: 0, note: "" as string };
  if (!key) return { ...out, note: "no GMGN key" };
  // One scan at a time: overlapping runs share GMGN's tiny weight bucket and trip 429s.
  const lock = Number(await getState(db, "wallet_scan_lock"));
  if (Number.isFinite(lock) && Date.now() - lock < 290_000) return { ...out, note: "another scan is running" };
  await setState(db, "wallet_scan_lock", String(Date.now()));
  try {
    const res = await scan(db, key, started, out);
    await setState(db, "wallet_scan_last", JSON.stringify({ at: new Date().toISOString(), ...res })).catch(() => undefined);
    return res;
  } finally {
    await setState(db, "wallet_scan_lock", "0").catch(() => undefined);
  }
}

type ScanOut = { cachedLists: number; freshTokens: number; walletsSeen: number; statsRefreshed: number; statsFailed: number; gmgnCalls: number; note: string };

/** wallet_stats with one patient retry when GMGN's bucket resets within ~20s. */
async function stats(db: AppDb, key: string, address: string, period: "7d" | "30d"): Promise<Record<string, unknown>> {
  const q = { chain: "sol", wallet_address: address, period };
  try {
    return await gmgnGet(db, key, "/v1/user/wallet_stats", q);
  } catch (error) {
    if (!(error instanceof GmgnError && error.status === 429)) throw error;
    const wait = (error.resetAt ?? Date.now() + 5_000) - Date.now();
    if (wait > 20_000) throw error;
    await sleep(Math.max(wait, 3_000) + 500);
    return gmgnGet(db, key, "/v1/user/wallet_stats", q);
  }
}

async function scan(db: AppDb, key: string, started: number, out: ScanOut) {

  // 1) Free: every cached token-wallet list.
  const cached = asRows<{ k: string; v: string }>(await db.execute(sql`SELECT k, v FROM gmgn_state WHERE k LIKE 'wallets:%' OR k LIKE 'bcwallets:%'`));
  const seen: Seen[] = [];
  for (const row of cached) {
    try {
      const parsed = JSON.parse(row.v) as { smart?: TaggedWallet[]; kol?: TaggedWallet[]; bc?: TaggedWallet[] };
      const mint = row.k.slice(row.k.indexOf(":") + 1);
      seen.push(...fromLists(mint, parsed.smart ?? [], parsed.kol ?? [], (parsed.bc ?? []).map((w) => ({ ...w, bc: true }))));
      out.cachedLists++;
    } catch { /* skip */ }
  }

  // 2) A few fresh holder pulls on active tokens with the most SM/KOL, not scanned recently.
  const cands = asRows<{ mint: string }>(await db.execute(sql`
    SELECT t.mint FROM tokens t
    LEFT JOIN gmgn_state s ON s.k = 'wscan:' || t.mint
    LEFT JOIN gmgn_state b ON b.k = 'bcwallets:' || t.mint
    WHERE t.gmgn IS NOT NULL AND t.gmgn_at > now() - interval '6 hours'
      AND (s.updated_at IS NULL OR b.k IS NULL OR s.updated_at < now() - make_interval(secs => ${RESCAN_TOKEN_MS / 1000}))
    ORDER BY COALESCE((t.gmgn->>'smartDegen')::numeric, 0) + 2 * COALESCE((t.gmgn->>'renowned')::numeric, 0) DESC, t.gmgn_at DESC
    LIMIT ${TOKENS_PER_RUN}`));
  for (const { mint } of cands) {
    if (Date.now() - started > 75_000 || (await paused(db)) || (await budgetLeft(db)) < 2) break;
    const lists = await getTokenWallets(db, mint);
    if (!lists.cached) { out.gmgnCalls += 2; await sleep(HOLDER_GAP_MS); }
    let bc: TaggedWallet[] = [];
    if (!(await paused(db)) && (await budgetLeft(db)) >= 1) {
      bc = (await pullBc(db, key, mint)) ?? [];
      out.gmgnCalls++;
    }
    await setState(db, `wscan:${mint}`, String(Date.now()));
    seen.push(...fromLists(mint, lists.smart, lists.kol, bc));
    out.freshTokens++;
    await sleep(HOLDER_GAP_MS);
  }
  out.walletsSeen = await upsertSeen(db, seen);

  // 3) Stats for never-checked or stalest wallets.
  const left = await budgetLeft(db);
  const n = Math.max(0, Math.min(MAX_WALLETS_PER_RUN, Math.floor(left / 2)));
  if (n === 0) return { ...out, note: "no GMGN budget left for stats" };
  const due = asRows<{ address: string }>(await db.execute(sql`
    SELECT address FROM smart_wallets
    WHERE stats_updated_at IS NULL OR stats_updated_at < now() - make_interval(hours => ${STATS_TTL_H})
    ORDER BY stats_updated_at NULLS FIRST, last_seen DESC LIMIT ${n}`));
  for (const { address } of due) {
    if (Date.now() - started > DEADLINE_MS) { out.note = "deadline"; break; }
    const until = Number(await getState(db, "paused_until"));
    if (Number.isFinite(until) && until > Date.now()) {
      if (until - Date.now() > 20_000) { out.note = "paused (429)"; break; }
      await sleep(until - Date.now() + 500);
    }
    try {
      const d7 = parseStats(await stats(db, key, address, "7d"));
      out.gmgnCalls++;
      await sleep(STATS_GAP_MS);
      const d30 = parseStats(await stats(db, key, address, "30d"));
      out.gmgnCalls++;
      const name = d30.name ?? d7.name;
      const twitter = d30.twitter ?? d7.twitter;
      const tagList = [...new Set([...d30.tags, ...d7.tags])];
      const tags = sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(tagList)}::jsonb))`;
      await db.execute(sql`UPDATE smart_wallets SET
        name = COALESCE(${name}, name), twitter = COALESCE(${twitter}, twitter),
        tags = CASE WHEN cardinality(${tags}) > 0 THEN ${tags} ELSE tags END,
        source = CASE WHEN 'kol' = ANY(${tags}) OR 'renowned' = ANY(${tags}) THEN 'kol' ELSE source END,
        labels = ARRAY(SELECT DISTINCT unnest(labels || CASE WHEN 'kol' = ANY(${tags}) OR 'renowned' = ANY(${tags}) THEN ARRAY['kol'] ELSE ARRAY[]::text[] END
          || CASE WHEN 'smart_degen' = ANY(${tags}) THEN ARRAY['smart'] ELSE ARRAY[]::text[] END
          || CASE WHEN 'bluechip_owner' = ANY(${tags}) THEN ARRAY['bc'] ELSE ARRAY[]::text[] END)),
        winrate_7d = ${d7.winrate}, profit_7d = ${d7.profit}, pnl_7d = ${d7.pnl}, buys_7d = ${d7.buys}, sells_7d = ${d7.sells}, tokens_7d = ${d7.tokens}, hold_7d = ${d7.hold},
        winrate_30d = ${d30.winrate}, profit_30d = ${d30.profit}, pnl_30d = ${d30.pnl}, buys_30d = ${d30.buys}, sells_30d = ${d30.sells}, tokens_30d = ${d30.tokens}, hold_30d = ${d30.hold},
        stats_updated_at = now(), stats_error = NULL
        WHERE address = ${address}`);
      out.statsRefreshed++;
    } catch (error) {
      if (error instanceof GmgnError && error.status === 429) {
        if (error.resetAt) await setState(db, "paused_until", String(Math.max(error.resetAt, Date.now() + 5_000))).catch(() => undefined);
        out.note = "429, stopped";
        break;
      }
      out.statsFailed++;
      // Park failures for a full TTL so one bad wallet doesn't eat every run.
      await db.execute(sql`UPDATE smart_wallets SET stats_updated_at = now(), stats_error = ${error instanceof Error ? error.message.slice(0, 80) : "error"} WHERE address = ${address}`);
    }
    await sleep(STATS_GAP_MS);
  }
  return out;
}

export type WalletRow = {
  address: string; name: string | null; twitter: string | null; tags: string[]; source: string; labels: string[];
  seenTokens: number; lastSeen: string;
  wr7: number | null; wr30: number | null; profit7: number | null; profit30: number | null;
  pnl7: number | null; pnl30: number | null; tokens7: number | null; tokens30: number | null;
  hold7: number | null; hold30: number | null; buys30: number | null; sells30: number | null;
  updatedAt: string | null;
};

export async function listWallets(db: AppDb) {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT * FROM smart_wallets ORDER BY winrate_30d DESC NULLS LAST LIMIT 2000`));
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  const wallets: WalletRow[] = rows.map((r) => ({
    address: String(r.address), name: (typeof r.label === "string" && r.label.trim() ? r.label.trim() : (r.name as string) ?? null), twitter: (r.twitter as string) ?? null,
    tags: Array.isArray(r.tags) ? (r.tags as string[]) : [], source: String(r.source),
    labels: Array.isArray(r.labels) && r.labels.length ? (r.labels as string[]) : [String(r.source)],
    seenTokens: Number(r.seen_token_count) || 0, lastSeen: iso(r.last_seen) ?? "",
    wr7: num(r.winrate_7d), wr30: num(r.winrate_30d), profit7: num(r.profit_7d), profit30: num(r.profit_30d),
    pnl7: num(r.pnl_7d), pnl30: num(r.pnl_30d), tokens7: int(r.tokens_7d), tokens30: int(r.tokens_30d),
    hold7: num(r.hold_7d), hold30: num(r.hold_30d), buys30: int(r.buys_30d), sells30: int(r.sells_30d),
    updatedAt: iso(r.stats_updated_at),
  }));
  const lastRaw = await getState(db, "wallet_scan_last");
  let lastScan: unknown = null;
  try { lastScan = lastRaw ? JSON.parse(lastRaw) : null; } catch { /* ignore */ }
  const scanAt = lastScan && typeof lastScan === "object" && "at" in (lastScan as object)
    ? { at: String((lastScan as { at?: unknown }).at ?? "") }
    : null;
  return { wallets, total: wallets.length, withStats: wallets.filter((w) => w.updatedAt && w.wr30 != null).length, lastScan: scanAt };
}

export async function renameSmartWallet(db: AppDb, input: { address?: unknown; name?: unknown; label?: unknown }) {
  const address = normalizeAddress(input.address);
  const label = requireLabel(input.name ?? input.label);
  const rows = asRows<{ address: string }>(await db.execute(sql`
    UPDATE smart_wallets SET label = ${label} WHERE address = ${address} RETURNING address`));
  if (!rows.length) throw new HttpError(404, "Wallet not found.");
  return { wallet: { address, name: label } };
}

