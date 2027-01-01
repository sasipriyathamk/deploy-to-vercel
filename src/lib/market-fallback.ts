import { stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";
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
import {blankToNull,httpsUrl} from "@/lib/logic/metadata";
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
  mint?: string;
  symbol?: string|null; name?: string|null; imageUrl?: string|null;
  /** Null only when the provider explicitly reports no graduated pool. */
  migrationKnown?: boolean;
  mcap: number | null; price: number | null; liq: number | null;
  graduatedPool: string | null; firstPool: string | null; launchpad: string | null;
  s5m: JupStats; s1h: JupStats; s6h: JupStats; s24h: JupStats;
  at: string;
};
export type GmgnRow = {
  capOrigin?: string;
  quoteMint?: string;
  quoteReceivedAt?: number;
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
    mint: typeof raw.id === "string" ? raw.id : undefined,
    symbol:blankToNull(typeof raw.symbol==="string"?raw.symbol:null),name:blankToNull(typeof raw.name==="string"?raw.name:null),imageUrl:httpsUrl(raw.icon),
    migrationKnown: raw.graduatedPool === null || (typeof raw.graduatedPool === "string" && raw.graduatedPool.length > 0),
    capOrigin: pos(raw.mcap) ? "jupiter.marketCap" : pos(raw.fdv) ? "jupiter.fdv" : undefined,
    mcap: pos(raw.mcap) ?? pos(raw.fdv), price: pos(raw.usdPrice), liq: asNumber(raw.liquidity),
    graduatedPool: typeof raw.graduatedPool === "string" && raw.graduatedPool ? raw.graduatedPool : null,
    firstPool: typeof (raw.firstPool as { id?: unknown } | undefined)?.id === "string" ? String((raw.firstPool as { id: string }).id) : null,
    launchpad: typeof raw.launchpad === "string" ? raw.launchpad : null,
    s5m: stats(raw.stats5m), s1h: stats(raw.stats1h), s6h: stats(raw.stats6h), s24h: stats(raw.stats24h), at: nowIso,
  };
}

/** Only use the verified same-mint identity; no price, receipt or score changes. */
export function withJupiterIdentity(current:MarketSnapshot,j:JupRow|null,mint:string):MarketSnapshot{
  if(j?.mint!==mint)return current;
  return {...current,symbol:blankToNull(current.symbol)??blankToNull(j.symbol),
    name:blankToNull(current.name)??blankToNull(j.name),imageUrl:httpsUrl(current.imageUrl)??httpsUrl(j.imageUrl)};
}

export function gmgnRowFrom(g: unknown): GmgnRow | null {
  if (!g || typeof g !== "object") return null;
  const o = g as Record<string, unknown>;
  return {
    capOrigin:o.src==="rank"?"gmgn.marketCap":o.src==="info"||o.src==="watch"?"gmgn.estimatedSupply":"gmgn.unverifiedCap",
    quoteMint:typeof o.quoteMint==="string"?o.quoteMint:undefined,
    quoteReceivedAt:typeof o.quoteReceivedAt==="number"&&Number.isSafeInteger(o.quoteReceivedAt)?o.quoteReceivedAt:undefined,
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
  if (snap.liqUsd == null || snap.volH1 == null || snap.priceUsd==null || snap.mcapUsd==null) return "partial_null";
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
    return { kind: "keep", migrated: jup && !jup.none && jup.migrationKnown === true && !!(jup.price || jup.mcap) && !migratedByGmgn ? false : null, note: "curve pair confirmed" };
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
  // Missing core data: prefer a whole valid alternate tuple, not a hybrid set of fields.
  if(jup?.price&&jm&&jup.capOrigin==="jupiter.marketCap"&&(snap.priceUsd==null||snap.mcapUsd==null))return {kind:"jupiter",note:"dex core unavailable"};
  // Other partial data: pool-specific vs token-aggregate cannot be safely mixed.
  if (jup && jm && pos(snap.mcapUsd) && Math.abs(jm / pos(snap.mcapUsd)! - 1) <= DIVERGE) return { kind: "fill", note: "dex null liq/vol; token aggregate cannot fill pool fields" };
  return { kind: "keep", note: "nothing to fill" };
}

function mergeFrom(base: MarketSnapshot, j: JupRow, source: string, mint: string): MarketSnapshot {
  // Whole-token fallback is a separate tuple, not an excuse to inherit stale pool data.
  const at=Date.parse(j.at);
  if(!Number.isFinite(at)||at>Date.now()||Date.now()-at>JUP_TTL_MS) return base;
  const out:MarketSnapshot={
    ...emptySnapshot(source), symbol:base.symbol,name:base.name,imageUrl:base.imageUrl,socials:base.socials,
    baseMint:mint, priceUsd:j.price,mcapUsd:j.mcap,capOrigin:j.capOrigin,liqUsd:j.liq,
    volM5:j.s5m.vol,volH1:j.s1h.vol,volH6:j.s6h.vol,volH24:j.s24h.vol,
    buysM5:j.s5m.buys,sellsM5:j.s5m.sells,buysH1:j.s1h.buys,sellsH1:j.s1h.sells,priceChangeH1:j.s1h.chg,
    pairCount:Math.max(1,base.pairCount),poolAddress:null,
    migrated:j.graduatedPool?true:j.migrationKnown===true&&isCurveDex(base.dexId)&&!!(j.price||j.mcap)?false:base.migrated??null,
    dexId:j.graduatedPool?"migrated_pool":base.dexId,
  };
  return stampSnapshotReceipt(out,mint,"token",at,at);
}
export function snapshotFromJupiter(base: MarketSnapshot,j:JupRow,mint=base.baseMint??""): MarketSnapshot {
  return mergeFrom(base,j,"jupiter",mint);
}
export function snapshotFromGmgn(base:MarketSnapshot,g:GmgnRow,mint=base.baseMint??""):MarketSnapshot {
  if(g.at==null||g.at>Date.now()||Date.now()-g.at>GMGN_FRESH_MS)return base;
  const migrated=!!g.exchange&&!isCurveExchange(g.exchange);
  const out:MarketSnapshot={...emptySnapshot("gmgn"),symbol:base.symbol,name:base.name,imageUrl:base.imageUrl,socials:base.socials,
    baseMint:mint,priceUsd:g.price,mcapUsd:g.mcap,capOrigin:g.mcap!=null?(g.capOrigin??"gmgn.unverifiedCap"):undefined,
    liqUsd:g.liq,volH1:g.vol1h,buysH1:g.buys1h,sellsH1:g.sells1h,priceChangeH1:g.change1h,
    pairCount:Math.max(1,base.pairCount),poolAddress:null,migrated:migrated?true:base.migrated??null,
    dexId:migrated?"migrated_pool":base.dexId};
  // Old row persistence time is not a provider receipt. Preserve contextual display
  // values, but no canonical observation/entry clock until the normal writer returns
  // actual exact-mint proof. Never manufacture a fresh receipt from a cache read.
  if(g.quoteMint!==mint||g.quoteReceivedAt==null||g.quoteReceivedAt<=0||g.quoteReceivedAt>g.at||g.quoteReceivedAt>Date.now())
    return {...out,marketReceipt:null,observedAt:new Date(g.at).toISOString(),priceObservedAt:null};
  return stampSnapshotReceipt(out,mint,"token",g.quoteReceivedAt,g.quoteReceivedAt);
}
/** Jupiter token statistics cannot prove a specific Dex pool's missing liquidity/volume.
 * Keep the available pair observation unchanged, including measured zero. */
export function fillFromJupiter(base: MarketSnapshot, _j: JupRow):MarketSnapshot {
  return base;
}

/** A real exact-mint positive observation; null ancillary values stay unknown. */
function validJupRow(row:JupRow,mint:string):boolean {
  return row.mint===mint && (pos(row.price)!=null || pos(row.mcap)!=null || !!row.graduatedPool) &&
    [row.s5m,row.s1h,row.s6h,row.s24h].every(s=>s&&[s.vol,s.buys,s.sells,s.chg].every(v=>v===null||typeof v==="number"&&Number.isFinite(v))) &&
    [row.price,row.mcap,row.liq].every(v=>v===null||typeof v==="number"&&Number.isFinite(v)&&v>=0);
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
        (hit.none ? (hit.verifiedAbsence !== true || age > JUP_MISS_TTL_MS) : !validJupRow(hit,mint))) {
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
        if (!validJupRow(row,mint)) continue; // ID-only rows prove neither market data nor absence/nonmigration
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
    const pairs = (body.pairs ?? []).filter((p) => p.baseToken?.address === mint && p.pairAddress === pool);
    if (pairs.length === 0) return null;
    const snap = snapshotFromPairs(mint, pairs);
    if (snap.pairCount === 0 || (pos(snap.priceUsd) == null && pos(snap.mcapUsd) == null)) return null;
    if (j?.mcap && pos(snap.mcapUsd) && Math.abs(pos(snap.mcapUsd)! / j.mcap - 1) > DIVERGE) return null;
    return stampSnapshotReceipt({...snap, socials:snap.socials??base.socials??null,symbol:snap.symbol??base.symbol,name:snap.name??base.name,imageUrl:snap.imageUrl??base.imageUrl,source:"dex_pair",poolAddress:pool,migrated:true},mint,"pool");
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
            id?:string;
            attributes?: {
              address?:unknown;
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
        const attr = body?.data?.id==="solana_"+mint||body?.data?.attributes?.address===mint?body?.data?.attributes:undefined;
        const price = pos(attr?.price_usd);
        const mcap = pos(attr?.market_cap_usd) ?? pos(attr?.fdv_usd);
        if (price != null || mcap != null) {
          const snap=stampSnapshotReceipt({...emptySnapshot("coingecko"),baseMint:mint,priceUsd:price,mcapUsd:mcap,
            capOrigin:pos(attr?.market_cap_usd)?"coingecko.marketCap":"coingecko.fdv",liqUsd:asNumber(attr?.total_reserve_in_usd),
            volH24:asNumber(attr?.volume_usd?.h24),symbol:base.symbol,name:base.name,imageUrl:base.imageUrl,socials:base.socials,pairCount:1},mint,"token");
          await cachePut(db,`freeq:${mint}`,snap);return snap;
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
          const snap=stampSnapshotReceipt({...emptySnapshot("jupiter"),baseMint:mint,priceUsd:price,symbol:base.symbol,name:base.name,imageUrl:base.imageUrl,socials:base.socials,pairCount:1},mint,"token");
          await cachePut(db,`freeq:${mint}`,snap);return snap;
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
            address?: unknown;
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
        const d = body?.data?.address===mint?body.data:undefined;
        const price = pos(d?.price);
        const mcap = pos(d?.mc) ?? pos(d?.fdv);
        if (price != null || mcap != null) {
          const snap=stampSnapshotReceipt({...emptySnapshot("birdeye"),baseMint:mint,priceUsd:price,mcapUsd:mcap,
            capOrigin:pos(d?.mc)?"birdeye.marketCap":"birdeye.fdv",liqUsd:asNumber(d?.liquidity),volH1:asNumber(d?.v1hUSD),volH24:asNumber(d?.v24hUSD),
            symbol:base.symbol,name:base.name,imageUrl:base.imageUrl,socials:base.socials,pairCount:1},mint,"token");
          await cachePut(db,`freeq:${mint}`,snap);return snap;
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
      if (plan.kind === "pool") next = (await pairSnapshot(db, mint, plan.pool, base, j,deadline)) ?? (j ? snapshotFromJupiter(base, j, mint) : null);
      else if (plan.kind === "jupiter" && j) next = snapshotFromJupiter(base, j, mint);
      else if (plan.kind === "gmgn" && c.gmgn) next = snapshotFromGmgn(base, c.gmgn, mint);
      else if (plan.kind === "fill" && j) next = fillFromJupiter(base, j);
      else if (plan.kind === "keep" && plan.migrated === false) next = { ...base, migrated: false };
      if ((!next || (next.priceUsd == null && next.mcapUsd == null)) && (reason === "no_data" || (base.priceUsd == null && base.mcapUsd == null))) {
        const freeQuote = await fallbackQuoteFromFreeKeys(db, mint, next ?? base,deadline);
        if (freeQuote) next = freeQuote;
      }
      // Identity is independent of price-source choice. Reuse the exact-mint search already made.
      if (j?.mint===mint && (next||snaps.has(mint))) {
        next=withJupiterIdentity(next??base,j,mint);
      }
      if (next) snaps.set(mint, next);
    }
    return snaps;
  } catch (error) {
    console.warn("[keel] market fallback", error instanceof Error ? error.message.slice(0, 120) : "failed");
    return snaps;
  }
}
