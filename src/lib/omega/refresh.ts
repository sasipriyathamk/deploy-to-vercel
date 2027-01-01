import {captureEntryObservations} from "@/lib/signals/observation";
import { canonicalMarketClockFence } from "@/lib/db/market-cas";
import { stampSnapshotReceipt, marketReceiptPatch } from "@/lib/logic/market-receipt.mjs";
import { guardQuotes } from "@/lib/logic/quote-integrity";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { getAccountData, preferGraduatedPools, providerFetch, snapshotFromPairs } from "@/lib/market";
import { refreshGains } from "@/lib/pipeline";

type DexPairs = Parameters<typeof snapshotFromPairs>[1];
const BATCH = 30;
export const FULL_REFRESH_LIMIT = 120;

/**
 * Tokens Omega ranks: only Keel conf80-locked tokens, in Omega's priority order:
 * recent buyers first, then more Intel wallets, then the stalest reading. Reads only, one statement.
 */
export async function omegaWindow(db: AppDb): Promise<{ mint: string; checked: number | null }[]> {
  const rows = asRows<{ mint: string; checked: string | null }>(
    await db.execute(sql`
      select t.mint, extract(epoch from t.last_checked_at)::float8 * 1000 checked
      from conf80_locks c join tokens t on t.mint = c.mint
      left join (
        select r.mint, max(r.block_time) last_buy, count(distinct r.wallet) buyers
        from raw_events r join wallets w on w.address = r.wallet and w.enabled and w.role is distinct from 'sniper_source'
        where not r.err and r.side = 'buy' and r.mint is not null
          and r.block_time > now() - interval '24 hours' and r.block_time <= now()
          and r.mint in (select mint from conf80_locks)
        group by r.mint
      ) f on f.mint = t.mint
      left join multi_intel m on m.mint = t.mint
      where (t.status<>'archived' or t.archive_reason is distinct from 'quiet_sub5k_24h'
        or greatest(t.price_at,t.archived_at)<now()-interval '24 hours' or f.last_buy>t.archived_at)
      order by (f.last_buy > now() - interval '30 minutes') desc nulls last,
               greatest(coalesce(f.buyers, 0), coalesce(m.wallet_count, 0)) desc,
               t.last_checked_at asc nulls first, t.mint`),
  );
  return rows.map((r) => ({ mint: r.mint, checked: r.checked == null ? null : Number(r.checked) }));
}

/** Price, market cap and liquidity for every window token: DexScreener, 30 mints per call, one batched write per call. */
async function lightPrices(db: AppDb, mints: string[], deadline: number) {
  let priced = 0;
  let calls = 0;
  const curve: { mint: string; pool: string }[] = [];
  for (let i = 0; i < mints.length && Date.now() + 8_000 < deadline; i += BATCH) {
    const batch = mints.slice(i, i + BATCH);
    let pairs: DexPairs;
    try {
      const response = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/tokens/v1/solana/${batch.join(",")}`, { deadline: deadline - 2_000 });
      calls += 1;
      if (!response.ok) break;
      const body = (await response.json()) as unknown;
      if (!Array.isArray(body)) break;
      pairs = body as DexPairs;
    } catch {
      break; // rate-limited or down: next run continues
    }
    // CRY-224: /tokens/v1 can return only the dead pumpfun curve pair of a graduated token; use the real pool.
    pairs = (await preferGraduatedPools(db, batch, pairs, deadline - 2_000)) as DexPairs;
    const at = new Date().toISOString();
    const accepted=await guardQuotes(db,new Map(batch.map(mint=>{const s=snapshotFromPairs(mint,pairs);return [mint,stampSnapshotReceipt(s,mint,"pool",s.observedAt?Date.parse(s.observedAt):Date.parse(at))];})),"dexscreener");
    const quotes=[...accepted].map(([mint,snap])=>({mint,snap}));
    const rows = quotes
      .filter((x) => (x.snap.priceUsd ?? 0) > 0)
       .flatMap(x=>{const r=marketReceiptPatch(x.snap,x.mint);return r.marketReceipt?[{mint:x.mint,price:x.snap.priceUsd,mcap:r.marketReceipt.fields.mc,liq:r.marketReceipt.fields.liq,at:new Date(r.marketReceipt.observedAt).toISOString(),receipt:r.marketReceipt,buys:x.snap.buysM5,sells:x.snap.sellsM5,volume:x.snap.volM5,mcap_at:r.mcapAt?.toISOString()??null}]:[]});
    for (const x of quotes) {
      const dex = (x.snap.dexId ?? "").toLowerCase();
      if ((x.snap.liqUsd ?? 0) <= 0 && x.snap.poolAddress && (dex === "pumpfun" || dex === "pump.fun")) curve.push({ mint: x.mint, pool: x.snap.poolAddress });
    }
    if (!rows.length) continue;
    const origins = quotes.filter(x => x.snap.capOrigin && (x.snap.priceUsd ?? 0)>0)
      .map(({mint,snap}) => [mint,snap.mcapUsd,snap.capOrigin]);
    if (origins.length) console.info("[omega:cap]", at, JSON.stringify(origins));
    const saved=asRows<{mint:string}>(await db.execute(sql`
      WITH saved AS (update tokens t set
        last_price_usd = v.price,
        last_mcap_usd = v.mcap,
        last_liq_usd = v.liq,
        price_at = v.at,market_receipt=v.receipt,mcap_at=v.mcap_at,market_source=v.receipt->>'source'
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as v(mint text, price float8, mcap float8, liq float8, at timestamptz,receipt jsonb,mcap_at timestamptz)
      where t.mint = v.mint and ${canonicalMarketClockFence({receipt:sql`t.market_receipt`,priceAt:sql`t.price_at`,mcapAt:sql`t.mcap_at`,incomingReceipt:sql`v.receipt`,incomingAt:sql`v.at`})} returning t.mint,t.confidence), captured AS (${captureEntryObservations(sql`jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS q0(mint text,receipt jsonb,buys int,sells int,volume float8)`)}) SELECT mint FROM saved`));
    priced += saved.length;
  }
  return { priced, calls, curve };
}

/** One free, quota-gated batch reserved for older locked runners with stale quotes.
 * Does not fetch Helius/Jupiter/AI, modify locks, or expand the normal collector.
 */
export async function entryQuoteTargets(db:AppDb){
  return asRows<{mint:string;runner:boolean}>(await db.execute(sql`
    WITH due AS MATERIALIZED (
      SELECT t.mint,COALESCE(c.entry_mcap_usd>0 AND t.last_mcap_usd>c.entry_mcap_usd,false) runner,
        (t.confidence>=85 OR (t.confidence>=80 AND m.wallet_count>=2)) qualified,
        t.mcap_at,g.last_surface_at
      FROM tokens t LEFT JOIN conf80_locks c USING(mint) LEFT JOIN multi_intel m USING(mint)
      LEFT JOIN keel_entry_signal_guard g USING(mint)
      WHERE t.status IN ('watching','candidate')
        AND t.last_mcap_usd BETWEEN 11000 AND 15000000 AND t.last_liq_usd>=8500
        AND t.price_at BETWEEN now()-interval '2 hours' AND now()
        AND (t.mcap_at IS NULL OR t.mcap_at<now()-interval '3 minutes')
        AND c.relock IS NOT TRUE AND c.holders_unverified IS NOT TRUE
        AND ((c.entry_mcap_usd>0 AND t.last_mcap_usd>c.entry_mcap_usd)
          OR (t.confidence>=80 AND (c.mint IS NOT NULL OR m.wallet_count>=2)))
        AND NOT EXISTS(SELECT 1 FROM intel_entries e WHERE e.mint=t.mint AND e.excluded_at IS NOT NULL)
    ), runners AS MATERIALIZED (
      SELECT * FROM due WHERE runner ORDER BY qualified DESC NULLS LAST,
        (last_surface_at IS NULL OR last_surface_at<=now()-interval '24 hours') DESC,mcap_at ASC NULLS FIRST,mint LIMIT 20
    ), others AS MATERIALIZED (
      SELECT * FROM due WHERE NOT runner ORDER BY qualified DESC NULLS LAST,
        (last_surface_at IS NULL OR last_surface_at<=now()-interval '24 hours') DESC,mcap_at ASC NULLS FIRST,mint LIMIT 10
    ), spill AS (
      SELECT * FROM due d WHERE NOT EXISTS(SELECT 1 FROM runners r WHERE r.mint=d.mint)
        AND NOT EXISTS(SELECT 1 FROM others o WHERE o.mint=d.mint)
      ORDER BY qualified DESC NULLS LAST,mcap_at ASC NULLS FIRST,mint
      LIMIT (30-(SELECT count(*) FROM runners)-(SELECT count(*) FROM others))
    )
    SELECT mint,runner FROM runners UNION ALL SELECT mint,runner FROM others UNION ALL SELECT mint,runner FROM spill`));
}
export async function refreshEntryQuoteLane(db:AppDb,deadline:number){
  if(Date.now()+8000>=deadline)return {requested:0,runnerRequested:0,priced:0,calls:0};
  const rows=await entryQuoteTargets(db);
  const result=await lightPrices(db,rows.map(r=>r.mint),deadline);
  return {requested:rows.length,runnerRequested:rows.filter(r=>r.runner).length,priced:result.priced,calls:result.calls};
}

const CURVE_PER_RUN = 40;
const CURVE_REAL_SOL_OFFSET = 32; // pump.fun BondingCurve: 8-byte discriminator, then virtual token, virtual SOL, real token, real SOL (u64 LE)

/**
 * Liquidity fallback for pump.fun tokens DexScreener gives no liquidity for: SOL actually held by the bonding curve,
 * read with one getAccountInfo each (Helius, inside the shared gate), converted at the live SOL price.
 */
export async function dueCurveMints(db:AppDb,mints:string[]):Promise<Set<string>> {
  if(!mints.length)return new Set();
  const rows=asRows<{mint:string}>(await db.execute(sql`select t.mint from tokens t left join omega_curve_liq c on c.mint = t.mint
    where t.mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb)) and (c.at is null or c.at < now() - interval '25 minutes')`));
  return new Set(rows.map(r=>r.mint));
}
async function curveLiquidity(db: AppDb, candidates: { mint: string; pool: string }[], deadline: number) {
  const due = await dueCurveMints(db,candidates.map(c=>c.mint));
  const todo = candidates.filter((c) => due.has(c.mint)).slice(0, CURVE_PER_RUN);
  if (!todo.length) return 0;
  let solUsd = 0;
  try {
    const res = await providerFetch(db, "dexscreener", "https://api.dexscreener.com/tokens/v1/solana/So11111111111111111111111111111111111111112", { deadline: deadline - 2_000 });
    const pairs = (await res.json()) as { priceUsd?: string; liquidity?: { usd?: number } }[];
    const best = [...pairs].sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    solUsd = Number(best?.priceUsd ?? 0);
  } catch {
    return 0;
  }
  if (!(solUsd > 0)) return 0;
  const out: { mint: string; liq: number; sol: number }[] = [];
  for (const c of todo) {
    if (Date.now() + 4_000 > deadline) break;
    try {
      const data = await getAccountData(db, c.pool, deadline - 2_000);
      if (!data || data.length < 49) continue;
      const sol = Number(data.readBigUInt64LE(CURVE_REAL_SOL_OFFSET)) / 1e9;
      if (Number.isFinite(sol) && sol >= 0) out.push({ mint: c.mint, liq: sol * solUsd, sol });
    } catch {
      break; // rate-limited: remaining tokens use the estimate until the next run
    }
  }
  if (out.length)
    await db.execute(sql`insert into omega_curve_liq (mint, liq_usd, sol, source, at)
      select mint, liq, sol, 'pump_curve', now() from jsonb_to_recordset(${JSON.stringify(out)}::jsonb) as v(mint text, liq float8, sol float8)
      on conflict (mint) do update set liq_usd = excluded.liq_usd, sol = excluded.sol, at = excluded.at`);
  return out.length;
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
  const curveRead = light.curve.length ? await curveLiquidity(db, light.curve, deadline - 20_000) : 0;
  const stale = window
    .filter((w) => w.checked == null || w.checked < Date.now() - 20 * 60_000)
    .sort((a, b) => (a.checked ?? 0) - (b.checked ?? 0))
    .slice(0, FULL_REFRESH_LIMIT)
    .map((w) => w.mint);
  const full = stale.length && Date.now() + 12_000 < deadline ? await refreshGains(db, { mints: stale, deadline, reserveMs: 12_000 }) : { updated: 0 };
  return { window: window.length, priced: light.priced, dexCalls: light.calls, curveLiq: curveRead, full: full.updated };
}
