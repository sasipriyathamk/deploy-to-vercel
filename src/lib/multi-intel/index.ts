/**
 * Multi Intel: a token that 2+ distinct TRACKED wallets bought (any time). Sells never count.
 * It is a label + priority + alert only; it does not enter the Conf80 / A+ gates or any score.
 *
 * Source: raw_events (side = 'buy', not a failed tx) joined to the wallets table, so only currently tracked
 * wallets count. Recomputed from every buy for mints that saw a buy in the last day, so it is idempotent.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { compactUsd } from "@/lib/format";
import { exceedsMaxMcap } from "@/lib/market-bands";
import { NTFY_SERVER, NTFY_TIMEOUT_MS, dexscreenerUrl, gmgnUrl, ntfyTopic } from "@/lib/alerts/ntfy";

export const MULTI_INTEL_MIN_WALLETS = 2;
/** A token stays out of the archive sweep this long after the latest tracked-wallet buy. */
export const MULTI_INTEL_HOLD_HOURS = 6;

export type MultiWallet = { address: string; label: string; firstBuyAt: string | null };
export type MultiIntel = {
  wallets: number;
  labels: string[];
  detail: MultiWallet[];
  /** When the 2nd distinct wallet bought (the moment it became Multi Intel). */
  reachedAt: string;
  lastBuyAt: string | null;
};

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

export function parseWallets(raw: unknown): MultiWallet[] {
  let v = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return []; } }
  if (!Array.isArray(v)) return [];
  return v.map((w) => {
    const o = (w ?? {}) as Record<string, unknown>;
    return { address: String(o.address ?? ""), label: String(o.label ?? "wallet"), firstBuyAt: iso(o.firstBuyAt) };
  });
}

export function multiFromRow(r: Record<string, unknown>): MultiIntel {
  const detail = parseWallets(r.wallets);
  return {
    wallets: asNumber(r.wallet_count) ?? detail.length,
    labels: detail.map((w) => w.label),
    detail,
    reachedAt: iso(r.reached_at) ?? new Date().toISOString(),
    lastBuyAt: iso(r.last_buy_at),
  };
}

/** Multi Intel rows by mint (one mint, or all). Never throws (table may not exist yet). */
export async function loadMultiMap(db: AppDb, mint?: string): Promise<Map<string, MultiIntel>> {
  try {
    const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT mint, wallet_count, wallets, reached_at, last_buy_at FROM multi_intel
      WHERE wallet_count >= ${MULTI_INTEL_MIN_WALLETS} ${mint ? sql`AND mint = ${mint}` : sql``}`));
    return new Map(rows.map((r) => [String(r.mint), multiFromRow(r)]));
  } catch {
    return new Map();
  }
}

/**
 * Exact counts from raw_events for mints bought in the last day, ENABLED tracked wallets only (a disabled wallet
 * never makes or keeps a token Multi Intel). Counts can go down when a wallet is disabled; a mint that drops below
 * the minimum is demoted. Sells never count.
 */
export async function refreshMultiIntel(db: AppDb): Promise<{ touched: number; demoted: number }> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at, last_buy_at)
    SELECT f.mint, count(*)::int,
      jsonb_agg(jsonb_build_object('address', f.wallet, 'label', f.label, 'firstBuyAt', f.first_buy) ORDER BY f.first_buy),
      (array_agg(f.first_buy ORDER BY f.first_buy))[2], max(f.last_buy)
    FROM (
      SELECT r.mint, r.wallet, COALESCE(w.label, left(r.wallet, 4) || '…') AS label,
        min(COALESCE(r.block_time, r.ingested_at)) AS first_buy, max(COALESCE(r.block_time, r.ingested_at)) AS last_buy
      FROM raw_events r JOIN wallets w ON w.address = r.wallet AND w.enabled
      WHERE r.side = 'buy' AND r.mint IS NOT NULL AND NOT COALESCE(r.err, false)
        AND r.mint IN (SELECT mint FROM raw_events WHERE side = 'buy' AND mint IS NOT NULL AND ingested_at > now() - interval '1 day')
      GROUP BY r.mint, r.wallet, w.label
    ) f
    GROUP BY f.mint HAVING count(*) >= ${MULTI_INTEL_MIN_WALLETS}
    ON CONFLICT (mint) DO UPDATE SET
      wallets = EXCLUDED.wallets,
      wallet_count = EXCLUDED.wallet_count,
      reached_at = CASE WHEN multi_intel.wallet_count < ${MULTI_INTEL_MIN_WALLETS} THEN EXCLUDED.reached_at ELSE multi_intel.reached_at END,
      last_buy_at = EXCLUDED.last_buy_at,
      updated_at = now()
    WHERE EXCLUDED.wallet_count IS DISTINCT FROM multi_intel.wallet_count
       OR EXCLUDED.wallets IS DISTINCT FROM multi_intel.wallets
       OR EXCLUDED.last_buy_at IS DISTINCT FROM multi_intel.last_buy_at
    RETURNING mint`));
  const demoted = asRows<{ mint: string }>(await db.execute(sql`
    UPDATE multi_intel m SET wallet_count = COALESCE(x.n, 0), updated_at = now(),
      wallets = COALESCE((SELECT jsonb_agg(e) FROM jsonb_array_elements(m.wallets) e
        WHERE e->>'address' IN (SELECT address FROM wallets WHERE enabled)), '[]'::jsonb)
    FROM (
      SELECT m2.mint, (SELECT count(DISTINCT r.wallet)::int FROM raw_events r JOIN wallets w ON w.address = r.wallet AND w.enabled
        WHERE r.mint = m2.mint AND r.side = 'buy' AND NOT COALESCE(r.err, false)) AS n
      FROM multi_intel m2 WHERE m2.wallet_count >= ${MULTI_INTEL_MIN_WALLETS}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(m2.wallets) e JOIN wallets w ON w.address = e->>'address' WHERE NOT w.enabled)
    ) x
    WHERE x.mint = m.mint AND COALESCE(x.n, 0) < m.wallet_count
    RETURNING m.mint`));
  return { touched: rows.length, demoted: demoted.length };
}

/** Held in the watch list (never archived by the sweep) while a tracked wallet bought within the hold window. */
export async function isMultiIntelActive(db: AppDb, mint: string): Promise<boolean> {
  try {
    const rows = asRows<{ n: unknown }>(await db.execute(sql`SELECT 1 AS n FROM multi_intel
      WHERE mint = ${mint} AND wallet_count >= ${MULTI_INTEL_MIN_WALLETS} AND last_buy_at > now() - make_interval(hours => ${MULTI_INTEL_HOLD_HOURS}) LIMIT 1`));
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** Priority-refresh list: Multi Intel tokens still being tracked, newest buy first. */
export async function multiIntelMints(db: AppDb, limit = 30): Promise<string[]> {
  try {
    const rows = asRows<{ mint: string }>(await db.execute(sql`SELECT m.mint FROM multi_intel m JOIN tokens t ON t.mint = m.mint
      WHERE m.wallet_count >= ${MULTI_INTEL_MIN_WALLETS} AND t.status IN ('watching', 'candidate')
      ORDER BY m.last_buy_at DESC NULLS LAST LIMIT ${limit}`));
    return rows.map((r) => r.mint);
  } catch {
    return [];
  }
}

// ---- alert ----

export type MultiAlertFacts = {
  mint: string;
  symbol: string | null;
  name: string | null;
  count: number;
  previous: number;
  labels: string[];
  reachedAt: string | null;
  mcapUsd: number | null;
  liqUsd: number | null;
  confidence: number | null;
  locked: boolean;
};

export function multiTitle(f: Pick<MultiAlertFacts, "symbol" | "mint" | "count">): string {
  return `🧠 MULTI INTEL ×${f.count} · ${f.symbol ? `$${f.symbol}` : f.mint.slice(0, 6)}`;
}

const istTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) + " IST" : "—";

export function multiBody(f: MultiAlertFacts): string {
  const lines = [
    `${f.count} of your tracked wallets bought this${f.previous >= 2 ? ` (was ${f.previous})` : ""}: ${f.labels.join(", ")}`,
    `MC ${compactUsd(f.mcapUsd)} · Liq ${compactUsd(f.liqUsd)} · Conf ${f.confidence == null ? "—" : Math.round(f.confidence)}${f.locked ? " · Conf80 locked" : ""}`,
  ];
  if (f.previous < 2) lines.push(`2nd wallet bought ${istTime(f.reachedAt)}`);
  return lines.join("\n");
}

export function multiPayload(f: MultiAlertFacts, topic: string) {
  return {
    topic,
    title: multiTitle(f),
    message: multiBody(f),
    priority: 4,
    tags: ["brain", "busts_in_silhouette"],
    click: gmgnUrl(f.mint),
    actions: [{ action: "view", label: "DexScreener", url: dexscreenerUrl(f.mint) }],
  };
}

/**
 * Alert once when a token first reaches 2 wallets and again at each higher count. The claim is an atomic
 * UPDATE on notified_count, so two overlapping ticks cannot send the same count twice. Never throws.
 */
export async function flushMultiIntelAlerts(
  db: AppDb,
  options?: { fetcher?: typeof fetch; limit?: number },
): Promise<{ claimed: number; sent: number; skipped: number }> {
  const out = { claimed: 0, sent: 0, skipped: 0 };
  try {
    const limit = Math.max(1, Math.min(20, options?.limit ?? 10));
    const claimed = asRows<Record<string, unknown>>(await db.execute(sql`
      WITH cte AS (
        SELECT mint, notified_count FROM multi_intel
        WHERE wallet_count >= ${MULTI_INTEL_MIN_WALLETS} AND wallet_count > notified_count
        ORDER BY updated_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
      )
      UPDATE multi_intel m SET notified_count = m.wallet_count, notified_at = now()
      FROM cte WHERE m.mint = cte.mint
      RETURNING m.mint, m.wallet_count, cte.notified_count AS previous, m.wallets, m.reached_at`));
    out.claimed = claimed.length;
    if (!claimed.length) return out;
    const topic = ntfyTopic();
    const fetcher = options?.fetcher ?? fetch;
    for (const c of claimed) {
      const mint = String(c.mint);
      const t = asRows<Record<string, unknown>>(await db.execute(sql`SELECT t.symbol, t.name, t.confidence, t.last_mcap_usd, t.last_liq_usd,
        EXISTS (SELECT 1 FROM conf80_locks l WHERE l.mint = t.mint) AS locked FROM tokens t WHERE t.mint = ${mint}`))[0] ?? {};
      const mcap = asNumber(t.last_mcap_usd);
      if (!topic || exceedsMaxMcap(mcap)) { out.skipped += 1; continue; }
      const detail = parseWallets(c.wallets);
      const facts: MultiAlertFacts = {
        mint,
        symbol: (t.symbol as string | null) ?? null,
        name: (t.name as string | null) ?? null,
        count: asNumber(c.wallet_count) ?? detail.length,
        previous: asNumber(c.previous) ?? 0,
        labels: detail.map((w) => w.label),
        reachedAt: iso(c.reached_at),
        mcapUsd: mcap,
        liqUsd: asNumber(t.last_liq_usd),
        confidence: asNumber(t.confidence),
        locked: t.locked === true || t.locked === "t",
      };
      try {
        const res = await fetcher(NTFY_SERVER, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(multiPayload(facts, topic)),
          signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
        });
        if (res.ok) out.sent += 1;
        else console.warn("[keel] multi-intel ntfy rejected", res.status);
      } catch {
        console.warn("[keel] multi-intel ntfy failed");
      }
    }
    return out;
  } catch (error) {
    console.warn("[keel] multi-intel alerts", error instanceof Error ? error.message.slice(0, 120) : "error");
    return out;
  }
}

/** Per-tick step: refresh counts, then alert. Never throws. */
export async function runMultiIntelStep(db: AppDb): Promise<{ touched: number; sent: number } | null> {
  try {
    const { touched } = await refreshMultiIntel(db);
    const { sent } = await flushMultiIntelAlerts(db);
    return { touched, sent };
  } catch (error) {
    console.warn("[keel] multi-intel", error instanceof Error ? error.message.slice(0, 120) : "error");
    return null;
  }
}
