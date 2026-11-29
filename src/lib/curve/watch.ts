/**
 * Curve Watch: two sets of tokens that are still on their launch curve.
 *   A "Meteora 77+":      on the Meteora Dynamic Bonding Curve (not migrated), Keel conf >= 77 or Conf80-locked.
 *   B "Main wallet buy":  the main wallet made a real buy (SOL/WSOL/stable out, not a transfer) through a launch-curve
 *                         program, i.e. the token had not migrated when it was bought.
 * Read-only, no provider calls: market state comes from tokens.dex_id (written by the normal price refresh).
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";

export const MAIN_WALLET = process.env.KEEL_MAIN_WALLET?.trim() || "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
export const CURVE_MIN_CONF = 77;
/** Launch-curve programs: pump.fun bonding curve, Meteora DBC, Raydium LaunchLab. A buy through one of them is a pre-migration buy. */
export const CURVE_PROGRAMS = [
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", // pump.fun bonding curve
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN", // Meteora Dynamic Bonding Curve
  "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", // Raydium LaunchLab
] as const;

export type CurveState = "meteora_dbc" | "pump_curve" | "launchlab" | "migrated" | "unknown";

/** Current market state from the exchange id DexScreener reports. */
export function curveStateOf(dexId: string | null | undefined, gmgnExchange?: string | null, graduated?: boolean | null): CurveState {
  const d = (dexId ?? "").toLowerCase();
  const gx = (gmgnExchange ?? "").toLowerCase();
  if (d) {
    // A migrated token keeps its (empty) DBC pair on DexScreener: GMGN naming another pool means it has migrated.
    if (d.includes("dbc")) return gx && gx !== "meteora_virtual_curve" ? "migrated" : "meteora_dbc";
    // Same for pump.fun: DexScreener can keep the curve pair after the PumpSwap pool exists. GMGN naming another exchange = migrated.
    if (d === "pumpfun" || d === "pump.fun") return gx && gx !== "pump" ? "migrated" : "pump_curve";
    if (d.includes("launchlab") || d.includes("raydium_launch")) return "launchlab";
    return "migrated";
  }
  if ((gmgnExchange ?? "").toLowerCase() === "meteora_virtual_curve") return "meteora_dbc";
  if (graduated) return "migrated";
  return "unknown";
}

export const curveLabel = (s: CurveState): string =>
  s === "meteora_dbc" ? "On Meteora curve" : s === "pump_curve" ? "On pump curve" : s === "launchlab" ? "On LaunchLab curve" : s === "migrated" ? "Migrated" : "Curve unknown";

export type CurveTag = "meteora77" | "main";
export type CurveRow = {
  m: string; s: string; n: string | null; img: string | null;
  tags: CurveTag[]; locked: boolean;
  cf: number | null; mc: number | null; liq: number | null;
  /** Approx MC when the main wallet bought (its own price per token x supply x SOL price now). Null when it cannot be derived. */
  buyMc: number | null;
  /** MC when Keel first saw the token. */
  seenMc: number | null;
  state: CurveState;
  /** Set B: first / last curve buy by the main wallet and how many. Set A only: when Keel first saw the token. */
  buyAt: number | null; lastBuyAt: number | null; buys: number; sol: number | null; seenAt: number | null;
};

const PROGRAMS_SQL = sql`ARRAY[${sql.join(CURVE_PROGRAMS.map((p) => sql`${p}`), sql`, `)}]::text[]`;

export async function loadCurveWatch(db: AppDb): Promise<CurveRow[]> {
  const a = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT t.mint, t.symbol, t.name, t.image_url, t.confidence, t.last_mcap_usd, t.last_liq_usd, t.dex_id, t.graduated, t.first_seen_at,
      t.gmgn->>'exchange' AS gx, (c.mint IS NOT NULL) AS locked
    FROM tokens t LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE ((lower(coalesce(t.dex_id, '')) LIKE '%dbc%' AND coalesce(t.gmgn->>'exchange', 'meteora_virtual_curve') = 'meteora_virtual_curve')
        OR (t.dex_id IS NULL AND t.gmgn->>'exchange' = 'meteora_virtual_curve'))
      AND (t.confidence >= ${CURVE_MIN_CONF} OR c.mint IS NOT NULL)`));
  const b = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT e.mint, min(COALESCE(e.block_time, e.ingested_at)) AS first_at, max(COALESCE(e.block_time, e.ingested_at)) AS last_at,
      count(*)::int AS n, sum(-e.sol_delta) AS sol, sum(e.token_delta) AS tok
    FROM raw_events e
    WHERE e.wallet = ${MAIN_WALLET} AND e.side = 'buy' AND COALESCE(e.err, false) = false AND e.mint IS NOT NULL
      AND e.programs && ${PROGRAMS_SQL}
    GROUP BY e.mint`));
  const mints = [...new Set([...a.map((r) => String(r.mint)), ...b.map((r) => String(r.mint))])];
  if (mints.length === 0) return [];
  const list = sql.join(mints.map((m) => sql`${m}`), sql`, `);
  const toks = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT t.mint, t.symbol, t.name, t.image_url, t.confidence, t.last_mcap_usd, t.last_liq_usd, t.last_price_usd, t.first_seen_mcap_usd, t.dex_id, t.graduated, t.first_seen_at,
      t.gmgn->>'exchange' AS gx, (c.mint IS NOT NULL) AS locked
    FROM tokens t LEFT JOIN conf80_locks c ON c.mint = t.mint WHERE t.mint IN (${list})`));
  const byMint = new Map(toks.map((r) => [String(r.mint), r]));
  const buys = new Map(b.map((r) => [String(r.mint), r]));
  const aSet = new Set(a.map((r) => String(r.mint)));
  const sol = b.length ? await solUsdNow(db) : null;
  const rows: CurveRow[] = mints.map((m) => {
    const t = byMint.get(m);
    const buy = buys.get(m);
    const tags: CurveTag[] = [];
    if (aSet.has(m)) tags.push("meteora77");
    if (buy) tags.push("main");
    return {
      m,
      s: (t?.symbol as string | null) ?? m.slice(0, 5),
      n: (t?.name as string | null) ?? null,
      img: (t?.image_url as string | null) ?? null,
      tags,
      locked: Boolean(t?.locked),
      cf: asNumber(t?.confidence),
      mc: asNumber(t?.last_mcap_usd),
      liq: asNumber(t?.last_liq_usd),
      buyMc: buy ? buyMcapUsd(m, asNumber(buy.sol), asNumber(buy.tok), sol, asNumber(t?.last_mcap_usd), asNumber(t?.last_price_usd)) : null,
      seenMc: asNumber(t?.first_seen_mcap_usd),
      state: curveStateOf(t?.dex_id as string | null, t?.gx as string | null, t?.graduated as boolean | null),
      buyAt: asDate(buy?.first_at)?.getTime() ?? null,
      lastBuyAt: asDate(buy?.last_at)?.getTime() ?? null,
      buys: asNumber(buy?.n) ?? 0,
      sol: asNumber(buy?.sol),
      seenAt: asDate(t?.first_seen_at)?.getTime() ?? null,
    };
  });
  // Newest activity first: the main wallet's last curve buy, else when Keel first saw the token.
  return rows.sort((x, y) => (y.lastBuyAt ?? y.seenAt ?? 0) - (x.lastBuyAt ?? x.seenAt ?? 0));
}

/** Pump.fun supply is a fixed 1B tokens. Otherwise derive supply from the token's own MC / price. */
export function buyMcapUsd(mint: string, solSpent: number | null, tokens: number | null, solUsd: number | null, lastMcap: number | null, lastPrice: number | null): number | null {
  if (!(solSpent && solSpent > 0) || !(tokens && tokens > 0) || !(solUsd && solUsd > 0)) return null;
  const supply = mint.endsWith("pump") ? 1_000_000_000 : lastMcap && lastPrice && lastPrice > 0 ? lastMcap / lastPrice : null;
  return supply ? (solSpent / tokens) * supply * solUsd : null;
}

async function solUsdNow(db: AppDb): Promise<number | null> {
  try {
    const { getDexSnapshots } = await import("@/lib/market");
    const WSOL = "So11111111111111111111111111111111111111112";
    const p = (await getDexSnapshots(db, [WSOL])).get(WSOL)?.priceUsd;
    return p && p > 0 ? p : null;
  } catch {
    return null;
  }
}
