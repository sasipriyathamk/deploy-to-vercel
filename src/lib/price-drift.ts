/**
 * CRY-224 drift check: stored MC vs the highest-liquidity non-curve pool on DexScreener /latest/dex/tokens.
 * Read-only. Flags graduated tokens priced in the last 30 min whose stored MC differs by more than 25%.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { isPumpfunCurveDex, latestPairList } from "@/lib/curve-pair";

type Pair = { dexId?: string; baseToken?: { address?: string }; marketCap?: number | null; fdv?: number | null; liquidity?: { usd?: number | null } | null };
const SAMPLE = 60;
export const DRIFT_LIMIT = 0.25;

export async function priceDriftCheck(db: AppDb) {
  const rows = asRows<{ mint: string; symbol: string | null; mc: number; dex_id: string | null }>(await db.execute(sql`
    SELECT mint, symbol, last_mcap_usd mc, dex_id FROM tokens
    WHERE graduated AND last_mcap_usd > 0 AND price_at > now() - interval '30 minutes'
    ORDER BY price_at DESC LIMIT ${SAMPLE}`));
  const top = new Map<string, { mc: number; origin: string; dex: string | null }>();
  let calls = 0, failed = 0;
  // /latest/dex/tokens returns at most 30 pairs in total, so ask for only 4 mints per call.
  for (let i = 0; i < rows.length; i += 4) {
    const batch = rows.slice(i, i + 4).map((r) => r.mint);
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${batch.join(",")}`, { signal: AbortSignal.timeout(6_000), cache: "no-store" });
      calls += 1;
      if (!res.ok) { failed += 1; continue; }
      for (const p of latestPairList<Pair>(await res.json())) {
        const m = p.baseToken?.address;
        if (!m || isPumpfunCurveDex(p.dexId)) continue;
        const mc = Number(p.marketCap ?? p.fdv ?? 0);
        if (!(mc > 0)) continue;
        const cur = top.get(m);
        if (!cur || (p.liquidity?.usd ?? 0) > ((cur as { liq?: number }).liq ?? 0)) top.set(m, Object.assign({ mc, origin: p.marketCap==null ? "dexscreener.fdv" : "dexscreener.marketCap", dex: p.dexId ?? null }, { liq: p.liquidity?.usd ?? 0 }));
      }
    } catch {
      failed += 1;
    }
  }
  const mismatches = rows.flatMap((r) => {
    const t = top.get(r.mint);
    if (!t) return [];
    const drift = Number(r.mc) / t.mc - 1;
    return Math.abs(drift) > DRIFT_LIMIT ? [{ mint: r.mint, symbol: r.symbol, storedMc: Math.round(Number(r.mc)), poolMc: Math.round(t.mc), capOrigin: t.origin, poolDex: t.dex, storedDexId: r.dex_id, driftPct: Math.round(drift * 100) }] : [];
  });
  const compared = rows.filter((r) => top.has(r.mint)).length;
  return { alert: mismatches.length > 0, checked: rows.length, compared, dexCalls: calls, dexFailed: failed, mismatches: mismatches.slice(0, 20) };
}
