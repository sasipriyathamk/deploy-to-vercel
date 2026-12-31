import {validBirdeyeMint} from "@/lib/provider-failure.mjs";
/**
 * Market-data fallback chain (CRY-50). DexScreener is first. It is replaced or topped up only when it is clearly
 * wrong or empty, in this order:
 *   1. DexScreener again, by the PAIR ADDRESS of the migrated pool Jupiter names (source "dex_pair").
 *   2. Jupiter token data (price, mcap, liquidity, 1h stats), keyless lite API, cached 5 min per mint (source "jupiter").
 *   3. GMGN data already stored on the token by the GMGN step, no new call (source "gmgn", only when < 15 min old).
 * Top-up of a good Dex row (null liquidity or volume filled from Jupiter) is source "dex+jupiter".
 * Nothing here changes a healthy Dex answer, a real curve token, or a genuine zero.
 */
import { suspiciousQuote } from "@/lib/logic/quote-integrity";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import type { MarketSnapshot } from "@/lib/logic/funnel";
import { cachePut, cacheGet, emptySnapshot, providerFetch, snapshotFromPairs, type DexPair } from "@/lib/market";

export const JUP_TTL_MS = 5 * 60_000;
export const JUP_MISS_TTL_MS = 2 * 60_000;
/** Dex MC more than this far from an independent source is suspect. Once on a fallback, only a 15% gap hands back to Dex. */
export const DIVERGE = 0.3;
export const DIVERGE_BACK = 0.15;
const GMGN_FRESH_MS = 15 * 60_000;
const GMGN_CHECK_MS = 60 * 60_000;

const pos = (v: unknown): number | null => {
  const n = asNumber(v);
  return n != null && Number.isFinite(n) && n > 0 ? n : null;
};

export function isCurveDex(dexId: string | null | undefined): boolean {
  if (!dexId) return false;
  const id = dexId.toLowerCase();
  if (id.includes("pump") && (id.includes("swap") || id.includes("amm"))) return false;
  return id === "pumpfun" || id === "pump.fun" || id.includes("dbc") || id.includes("launchlab") || id.includes("raydium_launch");
}
const CURVE_EXCHANGES = new Set(["pump", "meteora_virtual_curve", "launchlab", "raydium_launchlab"]);
export const isCurveExchange = (x: string | null | undefined): boolean => !!x && CURVE_EXCHANGES.has(x.toLowerCase());
/** Names we use for non-exchange sources. They are never a real pool, so they never mean "graduated". */
export const PSEUDO_DEX = new Set(["geckoterminal", "jupiter", "jupiter_lite", "gmgn", "coingecko", "birdeye", "unavailable", "none"]);

export type JupStats = { vol: number | null; buys: number | null; sells: number | null; chg: number | null };
export type JupRow = {
  capOrigin?: string;
  none?: boolean;
  verifiedAbsence?: boolean;
  mcap: number | null; price: number | null; liq: number | null;
  graduatedPool: string | null; firstPool: string | null; launchpad: string | null;
  s5m: JupStats; s1h: JupStats; s6h: JupStats; s24h: JupStats;
  at: string;
};
export type GmgnRow = {
  at: number | null; mcap: number | null; liq: number | null; vol1h: number | null; price: number | null; exchange: string | null;
  buys1h: number | null; sells1h: number | null; change1h: number | null;
};
export type TokenCtx = { gmgn: GmgnRow | null; prevSource: string | null; lastPrice?:number|null;lastMc?:number|null;lastAt?:number|null };

function priceClock(base: MarketSnapshot) {
  return base.priceObservedAt === undefined ? base.observedAt ?? null : base.priceObservedAt;
}

function stats(raw: unknown): JupStats {
  const s = (raw ?? {}) as Record<string, unknown>;
  const b = asNumber(s.buyVolume), se = asNumber(s.sellVolume);
  return { vol: b == null && se == null ? null : (b ?? 0) + (se ?? 0), buys: asNumber(s.numBuys), sells: asNumber(s.numSells), chg: asNumber(s.priceChange) };
}

export function jupRowFrom(raw: Record<string, unknown>, nowIso = new Date().toISOString()): JupRow {
  return {
    capOrigin: pos(raw.mcap) ? "jupiter.marketCap" : pos(raw.fdv) ? "jupiter.fdv" : undefined,
    mcap: pos(raw.mcap) ?? pos(raw.fdv), price: pos(raw.usdPrice), liq: asNumber(raw.liquidity),
    graduatedPool: typeof raw.graduatedPool === "string" && raw.graduatedPool ? raw.graduatedPool : null,
    firstPool: typeof (raw.firstPool as { id?: unknown } | undefined)?.id === "string" ? String((raw.firstPool as { id: string }).id) : null,
    launchpad: typeof raw.launchpad === "string" ? raw.launchpad : null,
    s5m: stats(raw.stats5m), s1h: stats(raw.stats1h), s6h: stats(raw.stats6h), s24h: stats(raw.stats24h), at: nowIso,
  };
}

export function gmgnRowFrom(g: unknown): GmgnRow | null {
  if (!g || typeof g !== "object") return null;
  const o = g as Record<string, unknown>;
  return {
    at: asNumber(o.at), mcap: pos(o.mcapUsd), liq: asNumber(o.liqUsd), vol1h: asNumber(o.volume1h), price: pos(o.priceUsd),
    exchange: typeof o.exchange === "string" ? o.exchange : null, buys1h: asNumber(o.buys1h), sells1h: asNumber(o.sells1h), change1h: asNumber(o.change1h),
  };
}

const gmgnAge = (g: GmgnRow | null, now: number): number => {
  const age = g?.at != null && g.at > 0 && Number.isFinite(g.at) ? now - g.at : Infinity;
  return Number.isFinite(age) && age >= 0 ? age : Infinity;
};

/** Why a Dex snapshot needs a second opinion. Null = healthy, leave it alone. Pure. */
export function suspectReason(snap: MarketSnapshot, ctx: TokenCtx, now = Date.now()): "no_data" | "curve_pair" | "mc_diverge" | "partial_null" | "jump" | null {
  if (snap.pairCount === 0 || (pos(snap.priceUsd) == null && pos(snap.mcapUsd) == null)) return "no_data";
  if(suspiciousQuote(snap,{price:ctx.lastPrice??null,mc:ctx.lastMc??null,at:ctx.lastAt??null},now)) return "jump";
  if (isCurveDex(snap.dexId)) return "curve_pair";
  const g = ctx.gmgn;
  if (g && gmgnAge(g, now) <= GMGN_CHECK_MS && g.mcap && pos(snap.mcapUsd)) {
    const thr = ctx.prevSource === "jupiter" || ctx.prevSource === "gmgn" || ctx.prevSource === "dex_pair" ? DIVERGE_BACK : DIVERGE;
    if (Math.abs(pos(snap.mcapUsd)! / g.mcap - 1) > thr) return "mc_diverge";
  }
  if (snap.liqUsd == null || snap.liqUsd === 0 || snap.volH1 == null) return "partial_null";
  return null;
}

export type Plan =
  | { kind: "keep"; migrated?: boolean | null; note: string }
  | { kind: "pool"; pool: string; note: string }
  | { kind: "jupiter"; note: string }
  | { kind: "gmgn"; note: string }
  | { kind: "fill"; note: string };

/** What to do once Jupiter (maybe null) and stored GMGN are known. Pure. */
export function planFallback(reason: NonNullable<ReturnType<typeof suspectReason>>, snap: MarketSnapshot, jup: JupRow | null, ctx: TokenCtx, now = Date.now()): Plan {
  const g = ctx.gmgn;
  const jm = jup?.mcap ?? null;
  const gFresh = g != null && gmgnAge(g, now) <= GMGN_FRESH_MS;
  const gmgnPlan = (note: string): Plan => (gFresh && (g!.mcap || g!.price) ? { kind: "gmgn", note } : { kind: "keep", note: `${note}; no source` });
  if (reason === "no_data") {
    if (jup && (jm || jup.price)) return { kind: "jupiter", note: "dex empty" };
    return gmgnPlan("dex empty");
  }
  if (reason === "curve_pair") {
    const migratedByGmgn = g != null && gmgnAge(g, now) <= 2 * 3_600_000 && !!g.exchange && !isCurveExchange(g.exchange);
    const migrated = !!jup?.graduatedPool || migratedByGmgn;
    if (migrated) {
      if (jup?.graduatedPool) return { kind: "pool", pool: jup.graduatedPool, note: "dex shows curve pair, token migrated" };
      return jup && (jm || jup.price) ? { kind: "jupiter", note: "dex shows curve pair, token migrated" } : gmgnPlan("dex shows curve pair, token migrated");
    }
    // Still on the curve, or no evidence either way. Only an explicit "no graduated pool" from Jupiter clears a stale graduated flag.
    return { kind: "keep", migrated: jup && !jup.none && !migratedByGmgn ? false : null, note: "curve pair confirmed" };
  }
  if(reason==="jump"){
    if(jup?.price&&snap.priceUsd&&Math.abs(jup.price/snap.priceUsd-1)<=DIVERGE)return {kind:"keep",note:"extreme move second opinion obtained"};
    // The integrity guard will quarantine the raw candidate if it lacks corroboration.
    return {kind:"keep",note:"extreme move unconfirmed"};
  }
  if (reason === "mc_diverge") {
    if (jm && g?.mcap && Math.abs(jm / g.mcap - 1) <= DIVERGE) {
      return jup!.graduatedPool && jup!.graduatedPool !== snap.poolAddress
        ? { kind: "pool", pool: jup!.graduatedPool, note: "dex MC off vs jupiter+gmgn" }
        : { kind: "jupiter", note: "dex MC off vs jupiter+gmgn" };
    }
    return { kind: "keep", note: "sources disagree, dex kept" };
  }
  // partial_null: fill only from the same pool, judged by MC agreement.
  if (jup && jm && pos(snap.mcapUsd) && Math.abs(jm / pos(snap.mcapUsd)! - 1) <= DIVERGE) return { kind: "fill", note: "dex null liq/vol" };
  return { kind: "keep", note: "nothing to fill" };
}

function mergeFrom(base: MarketSnapshot, j: JupRow, source: string): MarketSnapshot {
  return {
    ...base,
    priceObservedAt: j.price != null ? j.at : priceClock(base),
    capOrigin: j.mcap != null ? j.capOrigin : base.capOrigin,
    priceUsd: j.price ?? base.priceUsd,
    mcapUsd: j.mcap ?? base.mcapUsd,
    liqUsd: j.liq ?? base.liqUsd,
    volM5: j.s5m.vol ?? base.volM5,
    volH1: j.s1h.vol ?? base.volH1,
    volH6: j.s6h.vol ?? base.volH6,
    volH24: j.s24h.vol ?? base.volH24,
    buysM5: j.s5m.buys ?? base.buysM5,
    sellsM5: j.s5m.sells ?? base.sellsM5,
    buysH1: j.s1h.buys ?? base.buysH1,
    sellsH1: j.s1h.sells ?? base.sellsH1,
    priceChangeH1: j.s1h.chg ?? base.priceChangeH1,
    pairCount: Math.max(1, base.pairCount),
    source,
    poolAddress: j.graduatedPool ?? base.poolAddress ?? null,
    // Jupiter shows no graduated pool for a token Dex still lists on a curve: it is still on the curve (clears a stale graduated flag).
    migrated: j.graduatedPool ? true : isCurveDex(base.dexId) ? false : base.migrated ?? null,
    observedAt: j.at,
  };
}

export function snapshotFromJupiter(base: MarketSnapshot, j: JupRow): MarketSnapshot {
  const out = mergeFrom(base, j, "jupiter");
  // A curve pair's dex id would label a migrated token as still on the curve. The real exchange is unknown here.
  if (isCurveDex(base.dexId) || !base.dexId || PSEUDO_DEX.has(base.dexId)) out.dexId = j.graduatedPool ? "migrated_pool" : base.dexId;
  return out;
}

export function snapshotFromGmgn(base: MarketSnapshot, g: GmgnRow): MarketSnapshot {
  const migrated = !!g.exchange && !isCurveExchange(g.exchange);
  return {
    ...base,
    priceObservedAt: g.price == null ? priceClock(base) : g.at == null ? null : new Date(g.at).toISOString(),
    capOrigin: g.mcap != null ? "gmgn.marketCap" : base.capOrigin,
    priceUsd: g.price ?? base.priceUsd,
    mcapUsd: g.mcap ?? base.mcapUsd,
    liqUsd: g.liq ?? base.liqUsd,
    volH1: g.vol1h ?? base.volH1,
    buysH1: g.buys1h ?? base.buysH1,
    sellsH1: g.sells1h ?? base.sellsH1,
    priceChangeH1: g.change1h ?? base.priceChangeH1,
    pairCount: Math.max(1, base.pairCount),
    source: "gmgn",
    migrated: migrated ? true : base.migrated ?? null,
    dexId: migrated && (isCurveDex(base.dexId) || !base.dexId) ? "migrated_pool" : base.dexId,
    observedAt: g.at != null ? new Date(g.at).toISOString() : new Date().toISOString(),
  };
}

/** Fill only what Dex left empty (null, or a 0 liquidity next to a real MC). A real Dex number is never overwritten. */
export function fillFromJupiter(base: MarketSnapshot, j: JupRow): MarketSnapshot {
  const liq = (base.liqUsd == null || base.liqUsd === 0) && (j.liq ?? 0) > 500 ? j.liq : base.liqUsd;
  const fill = <T,>(cur: T | null | undefined, next: T | null): T | null => (cur ?? next ?? null);
  return {
    ...base,
    liqUsd: liq ?? null,
    volM5: fill(base.volM5, j.s5m.vol), volH1: fill(base.volH1, j.s1h.vol), volH6: fill(base.volH6, j.s6h.vol), volH24: fill(base.volH24, j.s24h.vol),
    buysM5: fill(base.buysM5, j.s5m.buys), sellsM5: fill(base.sellsM5, j.s5m.sells), buysH1: fill(base.buysH1, j.s1h.buys), sellsH1: fill(base.sellsH1, j.s1h.sells),
    priceChangeH1: fill(base.priceChangeH1, j.s1h.chg),
    source: "dex+jupiter",
  };
}

// ---- IO ----

export async function jupiterRows(db: AppDb, mints: string[],deadline:number): Promise<Map<string, JupRow | null>> {
  const out = new Map<string, JupRow | null>();
  const missing: string[] = [];
  for (const mint of mints) {
    if(Date.now()>=deadline)break;
    const hit = await cacheGet<JupRow>(db, `jupq:${mint}`, JUP_TTL_MS);
    if (hit === undefined) { missing.push(mint); continue; }
    const age = Date.now() - Date.parse(hit.at);
    if (!Number.isFinite(age) || age < 0 || age > JUP_TTL_MS ||
        (hit.none && (hit.verifiedAbsence !== true || age > JUP_MISS_TTL_MS))) {
      missing.push(mint); continue;
    }
    out.set(mint, hit.none ? null : hit);
  }
  for (let i = 0; i < missing.length && Date.now()<deadline; i += 100) {
    const chunk = missing.slice(i, i + 100);
    let rows: unknown;
    try {
      const jupKey = process.env.JUPITER_API_KEY?.trim();
      let res: Response | null = null;
      try {
        const liteRes = await providerFetch(db,"jupiter_lite",`https://lite-api.jup.ag/tokens/v2/search?query=${chunk.join(",")}`,{timeoutMs:6_000,deadline});
        if(liteRes.ok)res=liteRes;
      }catch{}
      if(!res&&jupKey&&Date.now()<deadline){
        try{
          const authRes=await providerFetch(db,"jupiter",`https://api.jup.ag/tokens/v2/search?query=${chunk.join(",")}`,{timeoutMs:6_000,deadline,keyedFallback:true,headers:{"x-api-key":jupKey}});
          if(authRes.ok)res=authRes;
        }catch{}
      }
      if (!res) continue;
      rows = await res.json();
    } catch {
      continue; // rate limit, timeout, outage: callers keep what Dex gave
    }
    // An error body, ambiguous ID, or unrelated search result is not evidence of absence.
    if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== "object" || typeof r.id !== "string" || !r.id)) continue;
    const byId = new Map<string, Record<string, unknown>>();
    let ambiguous = false;
    for (const r of rows) {
      if (byId.has(r.id)) { ambiguous = true; break; }
      byId.set(r.id, r);
    }
    if (ambiguous) continue;
    for (const mint of chunk) {
      const raw = byId.get(mint);
      if (raw) {
        const row = jupRowFrom(raw);
        out.set(mint, row);
        await cachePut(db, `jupq:${mint}`, row);
      } else if (rows.length === 0) {
        // Only a well-formed empty search array establishes a confirmed absence here.
        // A non-empty partial/fuzzy result can be truncated; leave other mints unknown.
        out.set(mint, null);
        await cachePut(db, `jupq:${mint}`, { none: true, verifiedAbsence: true, at: new Date().toISOString() });
      }
    }
  }
  return out;
}

async function contexts(db: AppDb, mints: string[]): Promise<Map<string, TokenCtx>> {
  const out = new Map<string, TokenCtx>();
  if (mints.length === 0) return out;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT mint, gmgn, market_source,last_price_usd,last_mcap_usd,price_at FROM tokens WHERE mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})`));
  for (const r of rows) out.set(String(r.mint), { gmgn: gmgnRowFrom(r.gmgn), prevSource: typeof r.market_source === "string" ? r.market_source : null,lastPrice:pos(r.last_price_usd),lastMc:pos(r.last_mcap_usd),lastAt:r.price_at?new Date(r.price_at as string).getTime():null });
  return out;
}

async function pairSnapshot(db: AppDb, mint: string, pool: string, base: MarketSnapshot, j: JupRow | null,deadline:number): Promise<MarketSnapshot | null> {
  try {
    const res = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/latest/dex/pairs/solana/${encodeURIComponent(pool)}`, { timeoutMs: 6_000,deadline });
    if (!res.ok) return null;
    const body = (await res.json()) as { pairs?: DexPair[] | null };
    const pairs = (body.pairs ?? []).filter((p) => p.baseToken?.address === mint || p.quoteToken?.address === mint);
    if (pairs.length === 0) return null;
    const snap = snapshotFromPairs(mint, pairs);
    if (snap.pairCount === 0 || (pos(snap.priceUsd) == null && pos(snap.mcapUsd) == null)) return null;
    if (j?.mcap && pos(snap.mcapUsd) && Math.abs(pos(snap.mcapUsd)! / j.mcap - 1) > DIVERGE) return null;
    return {
      ...snap,
      socials: snap.socials ?? base.socials ?? null, symbol: snap.symbol ?? base.symbol, name: snap.name ?? base.name, imageUrl: snap.imageUrl ?? base.imageUrl,
      pairCreatedAt: base.pairCreatedAt ?? snap.pairCreatedAt ?? null,
      source: "dex_pair", poolAddress: pool, migrated: true, observedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Check the Dex snapshots of one batch and repair the suspect ones. `dexFailed` = the Dex call itself failed, so every
 * mint is "no_data". Returns the same map (repaired entries replaced). Never throws.
 */

async function fallbackQuoteFromFreeKeys(db: AppDb, mint: string, base: MarketSnapshot,deadline:number): Promise<MarketSnapshot | null> {
  if(Date.now()>=deadline)return null;
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint))return null;
  const cached = await cacheGet<MarketSnapshot | { none: true }>(db, `freeq:${mint}`, 2 * 60_000);
  if (cached) return "none" in cached ? null : cached;

  const nowIso = new Date().toISOString();

  // 2. CoinGecko Demo Onchain (COINGECKO_API_KEY, 100 RPM)
  const cgKey = process.env.COINGECKO_API_KEY?.trim();
  if (cgKey&&Date.now()<deadline) {
    try {
      const res = await providerFetch(
        db,
        "coingecko",
        `https://api.coingecko.com/api/v3/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`,
        {
          timeoutMs: 6_000,deadline,
          headers: { accept: "application/json", "x-cg-demo-api-key": cgKey },
        },
      );
      if (res.ok) {
        const body = (await res.json()) as {
          data?: {
            attributes?: {
              price_usd?: unknown;
              market_cap_usd?: unknown;
              fdv_usd?: unknown;
              total_reserve_in_usd?: unknown;
              volume_usd?: { h24?: unknown };
              symbol?: unknown;
              name?: unknown;
            };
          };
        };
        const attr = body?.data?.attributes;
        const price = pos(attr?.price_usd);
        const mcap = pos(attr?.market_cap_usd) ?? pos(attr?.fdv_usd);
        if (price != null || mcap != null) {
          const snap: MarketSnapshot = {
            ...base,
            priceObservedAt: price != null ? nowIso : priceClock(base),
            priceUsd: price ?? base.priceUsd,
            mcapUsd: mcap ?? base.mcapUsd,
            capOrigin: !mcap ? base.capOrigin : pos(attr?.market_cap_usd) ? "coingecko.marketCap" : "coingecko.fdv",
            liqUsd: pos(attr?.total_reserve_in_usd) ?? base.liqUsd,
            volH24: pos(attr?.volume_usd?.h24) ?? base.volH24,
            symbol: typeof attr?.symbol === "string" && attr.symbol ? base.symbol ?? attr.symbol : base.symbol,
            name: typeof attr?.name === "string" && attr.name ? base.name ?? attr.name : base.name,
            source: "coingecko",
            observedAt: nowIso,
          };
          await cachePut(db, `freeq:${mint}`, snap);
          return snap;
        }
      }
    } catch {
      // fall through to Birdeye
    }
  }

  // 1. Jupiter Price v3 (authenticated with JUPITER_API_KEY)
  const jupKey = process.env.JUPITER_API_KEY?.trim();
  if (jupKey&&Date.now()<deadline) {
    try {
      const res = await providerFetch(db, "jupiter", `https://api.jup.ag/price/v3?ids=${encodeURIComponent(mint)}`, {
        timeoutMs: 6_000,deadline,keyedFallback:true,
        headers: { "x-api-key": jupKey },
      });
      if (res.ok) {
        const body = (await res.json()) as Record<string, { usdPrice?: unknown; price?: unknown }>;
        const entry = body?.[mint];
        const price = pos(entry?.usdPrice ?? entry?.price);
        if (price != null) {
          const snap: MarketSnapshot = {
            ...base,
            priceObservedAt: nowIso,
            priceUsd: price,
            source: "jupiter",
            observedAt: nowIso,
          };
          await cachePut(db, `freeq:${mint}`, snap);
          return snap;
        }
      }
    } catch {
      // fall through to CoinGecko
    }
  }

  // 3. Birdeye token overview (BIRDEYE_API_KEY, <= 1 RPS via providerFetch gate)
  const beKey = process.env.BIRDEYE_API_KEY?.trim();
  if (beKey&&validBirdeyeMint(mint)&&Date.now()<deadline) {
    try {
      const res = await providerFetch(
        db,
        "birdeye",
        `https://public-api.birdeye.so/defi/token_overview?address=${encodeURIComponent(mint)}`,
        {
          timeoutMs: 6_000,deadline,keyedFallback:true,
          headers: { accept: "application/json", "X-API-KEY": beKey, "x-chain": "solana" },
        },
      );
      if (res.ok) {
        const body = (await res.json()) as {
          data?: {
            price?: unknown;
            mc?: unknown;
            fdv?: unknown;
            liquidity?: unknown;
            v1hUSD?: unknown;
            v24hUSD?: unknown;
            symbol?: unknown;
            name?: unknown;
          };
        };
        const d = body?.data;
        const price = pos(d?.price);
        const mcap = pos(d?.mc) ?? pos(d?.fdv);
        if (price != null || mcap != null) {
          const snap: MarketSnapshot = {
            ...base,
            priceObservedAt: price != null ? nowIso : priceClock(base),
            priceUsd: price ?? base.priceUsd,
            mcapUsd: mcap ?? base.mcapUsd,
            liqUsd: pos(d?.liquidity) ?? base.liqUsd,
            volH1: pos(d?.v1hUSD) ?? base.volH1,
            volH24: pos(d?.v24hUSD) ?? base.volH24,
            symbol: typeof d?.symbol === "string" && d.symbol ? base.symbol ?? d.symbol : base.symbol,
            name: typeof d?.name === "string" && d.name ? base.name ?? d.name : base.name,
            capOrigin: !mcap ? base.capOrigin : pos(d?.mc) ? "birdeye.marketCap" : "birdeye.fdv",
            source: "birdeye",
            observedAt: nowIso,
          };
          await cachePut(db, `freeq:${mint}`, snap);
          return snap;
        }
      }
    } catch {
      // ignore
    }
  }

  // Never cache budget/outage/deadline denial as confirmed absence.
  return null;
}

export async function reconcileSnapshots(db: AppDb, snaps: Map<string, MarketSnapshot>, mints: string[], dexFailed = false,deadline=Date.now()+12_000): Promise<Map<string, MarketSnapshot>> {
  try {
    const now = Date.now();
    if(now>=deadline)return snaps;
    const ctx = await contexts(db, mints);
    const suspects = new Map<string, NonNullable<ReturnType<typeof suspectReason>>>();
    for (const mint of mints) {
      const c = ctx.get(mint) ?? { gmgn: null, prevSource: null };
      const snap = snaps.get(mint);
      const reason = !snap || dexFailed ? "no_data" : suspectReason(snap, c, now);
      if (reason) suspects.set(mint, reason);
    }
    if (suspects.size === 0) return snaps;
    const jup = await jupiterRows(db, [...suspects.keys()],deadline);
    for (const [mint, reason] of suspects) {
      if(Date.now()>=deadline)break;
      const c = ctx.get(mint) ?? { gmgn: null, prevSource: null };
      const base = snaps.get(mint) ?? { ...emptySnapshot("dexscreener"), observedAt: new Date().toISOString() };
      const j = jup.get(mint) ?? null;
      const plan = planFallback(reason, base, j, c, now);
      let next: MarketSnapshot | null = null;
      if (plan.kind === "pool") next = (await pairSnapshot(db, mint, plan.pool, base, j,deadline)) ?? (j ? snapshotFromJupiter(base, j) : null);
      else if (plan.kind === "jupiter" && j) next = snapshotFromJupiter(base, j);
      else if (plan.kind === "gmgn" && c.gmgn) next = snapshotFromGmgn(base, c.gmgn);
      else if (plan.kind === "fill" && j) next = fillFromJupiter(base, j);
      else if (plan.kind === "keep" && plan.migrated === false) next = { ...base, migrated: false };
      if ((!next || (next.priceUsd == null && next.mcapUsd == null)) && (reason === "no_data" || (base.priceUsd == null && base.mcapUsd == null))) {
        const freeQuote = await fallbackQuoteFromFreeKeys(db, mint, next ?? base,deadline);
        if (freeQuote) next = freeQuote;
      }
      if (next) snaps.set(mint, next);
    }
    return snaps;
  } catch (error) {
    console.warn("[keel] market fallback", error instanceof Error ? error.message.slice(0, 120) : "failed");
    return snaps;
  }
}
