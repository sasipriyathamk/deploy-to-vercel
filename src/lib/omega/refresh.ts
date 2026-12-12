import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { providerFetch, snapshotFromPairs } from "@/lib/market";
import { refreshGains } from "@/lib/pipeline";

type DexPairs = Parameters<typeof snapshotFromPairs>[1];
const BATCH = 30;
export const FULL_REFRESH_LIMIT = 120;

/**
 * Tokens Omega ranks (successful buys by enabled wallets in the last 24h), in Omega's priority order:
 * recent buyers first, then more Intel wallets, then the stalest reading. Reads only, one statement.
 */
export async function omegaWindow(db: AppDb): Promise<{ mint: string; checked: number | null }[]> {
  const rows = asRows<{ mint: string; checked: string | null }>(
    await db.execute(sql`
      select t.mint, extract(epoch from t.last_checked_at)::float8 * 1000 checked from tokens t
      join (
        select r.mint, max(r.block_time) last_buy, count(distinct r.wallet) buyers
        from raw_events r join wallets w on w.address = r.wallet and w.enabled
        where not r.err and r.side = 'buy' and r.mint is not null
          and r.block_time > now() - interval '24 hours' and r.block_time <= now()
        group by r.mint
      ) f on f.mint = t.mint
      left join multi_intel m on m.mint = t.mint
      where t.status in ('watching', 'candidate')
      order by (f.last_buy > now() - interval '30 minutes') desc,
               greatest(f.buyers, coalesce(m.wallet_count, 0)) desc,
               t.last_checked_at asc nulls first, t.mint`),
  );
  return rows.map((r) => ({ mint: r.mint, checked: r.checked == null ? null : Number(r.checked) }));
}

/** Price, market cap and liquidity for every window token: DexScreener, 30 mints per call, one batched write per call. */
async function lightPrices(db: AppDb, mints: string[], deadline: number) {
  let priced = 0;
  let calls = 0;
  for (let i = 0; i < mints.length && Date.now() + 8_000 < deadline; i += BATCH) {
    const batch = mints.slice(i, i + BATCH);
    let pairs: DexPairs;
    try {
      const response = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/tokens/v1/solana/${batch.join(",")}`);
      calls += 1;
      if (!response.ok) break;
      const body = (await response.json()) as unknown;
      if (!Array.isArray(body)) break;
      pairs = body as DexPairs;
    } catch {
      break; // rate-limited or down: next run continues
    }
    const at = new Date().toISOString();
    const rows = batch
      .map((mint) => ({ mint, snap: snapshotFromPairs(mint, pairs) }))
      .filter((x) => (x.snap.priceUsd ?? 0) > 0)
      .map((x) => ({ mint: x.mint, price: x.snap.priceUsd, mcap: (x.snap.mcapUsd ?? 0) > 0 ? x.snap.mcapUsd : null, liq: (x.snap.liqUsd ?? 0) > 0 ? x.snap.liqUsd : null, at }));
    if (!rows.length) continue;
    await db.execute(sql`
      update tokens t set
        last_price_usd = v.price,
        last_mcap_usd = coalesce(v.mcap, t.last_mcap_usd),
        last_liq_usd = coalesce(v.liq, t.last_liq_usd),
        first_seen_mcap_usd = coalesce(t.first_seen_mcap_usd, v.mcap),
        first_seen_price_usd = coalesce(t.first_seen_price_usd, v.price),
        price_at = v.at
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as v(mint text, price float8, mcap float8, liq float8, at timestamptz)
      where t.mint = v.mint and (t.price_at is null or t.price_at <= v.at)`);
    priced += rows.length;
  }
  return { priced, calls };
}

/**
 * Keeps every input Omega needs current for the tokens it ranks, quota-safe for a free Neon:
 * 1) price / market cap / liquidity for ALL window tokens, batched (cheap, one write per 30 tokens);
 * 2) Keel's full refresh (confidence, score) for the stalest few, same path the gains cron uses, no Helius.
 * Runs every 10 minutes.
 */
export async function refreshOmegaInputs(db: AppDb, deadline: number) {
  const window = await omegaWindow(db);
  if (!window.length) return { window: 0, priced: 0, full: 0 };
  const light = await lightPrices(db, window.map((w) => w.mint), deadline - 25_000);
  const stale = window
    .filter((w) => w.checked == null || w.checked < Date.now() - 20 * 60_000)
    .sort((a, b) => (a.checked ?? 0) - (b.checked ?? 0))
    .slice(0, FULL_REFRESH_LIMIT)
    .map((w) => w.mint);
  const full = stale.length ? await refreshGains(db, { mints: stale, deadline, reserveMs: 6_000 }) : { updated: 0 };
  return { window: window.length, priced: light.priced, dexCalls: light.calls, full: full.updated };
}
