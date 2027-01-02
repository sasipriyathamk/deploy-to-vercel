import { stampSnapshotReceipt, marketReceiptPatch } from "@/lib/logic/market-receipt.mjs";
import {keyedFallbackCap,providerCooldown} from "@/lib/provider-failure.mjs";
import { guardQuotes } from "@/lib/logic/quote-integrity";
import { isPumpfunCurveDex, latestPairList, onlyPumpfunCurve, replaceDeadCurvePairs } from "@/lib/curve-pair";
import type { AppDb } from "@/lib/db/index";
import { PROTOCOL_VAULT_OWNERS, knownPoolAccounts } from "@/lib/protocol-accounts";
import {
  countGateCalls,
  noteProviderBackoff,
  readCacheEntry,
  recordProviderCall,
  reserveProviderSlot,
  writeCache,
} from "@/lib/db/repo";
import {
  PARSED_TX_CONFIG,
  PARSED_TX_METHOD_CONFIG,
  budgetPerMinute,
  exceedsProviderBudget,
  minGapMs,
  providerGate,
  rpcUrl,
  type ProviderName,
} from "@/lib/budgets";
import type { MarketSnapshot } from "@/lib/logic/funnel";
import {
  mergeMeta,
  parseGmgnToken,
  parseJupiterToken,
  parsePumpCoin,
  tradeFromRows,
  type ExternalTrade,
  type PublicTokenMeta,
} from "@/lib/logic/external";
import type { HeliusLike } from "@/lib/logic/parse";
import { emptySocials, hasStoredSocials, type TokenSocials } from "@/lib/logic/quality";
import { blankToNull, httpsUrl } from "@/lib/logic/metadata";
import { asNumber, asRows } from "@/lib/db/rows";
import { sql } from "drizzle-orm";

export type RateLimitReason = "budget" | "pace" | "http";

export class RateLimitError extends Error {
  readonly provider: string;
  readonly retryAfterMs: number;
  readonly reason: RateLimitReason;

  constructor(provider: string, retryAfterMs: number, reason: RateLimitReason = "budget") {
    super(`${provider} is over the free-tier budget`);
    this.name = "RateLimitError";
    this.provider = provider;
    this.retryAfterMs = retryAfterMs;
    this.reason = reason;
  }
}

const memory = new Map<string, { at: number; value: unknown }>();
const providerTail = new Map<string, Promise<void>>();
const inFlight = new Map<string, number>();

const MAX_INLINE_WAIT_MS = 3_000;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueProvider<T>(provider: string, task: () => Promise<T>): Promise<T> {
  const previous = providerTail.get(provider) ?? Promise.resolve();
  const run = previous.then(task, task);
  providerTail.set(
    provider,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

export function resetProviderGatesForTests(): void {
  providerTail.clear();
  inFlight.clear();
}

export function redactSecrets(message: string): string {
  return message.replace(/api-key=[^&\s"']+/gi, "api-key=redacted").slice(0, 500);
}

export function emptySnapshot(source = "none"): MarketSnapshot {
  return {
    priceUsd: null,
    mcapUsd: null,
    liqUsd: null,
    volM5: null,
    volH1: null,
    volH6: null,
    volH24: null,
    buysM5: null,
    sellsM5: null,
    buysH1: null,
    sellsH1: null,
    pairCount: 0,
    symbol: null,
    name: null,
    imageUrl: null,
    dexId: null,
    source,
    socials: null,
    priceChangeH1: null,
    pairCreatedAt: null,
  };
}

export type PairDisplay = {
  volH1: number | null;
  volH6: number | null;
  volH24: number | null;
  socials: TokenSocials | null;
};

/** Read display windows and socials off a cached Dex snapshot. Missing keys stay null. */
export function pairDisplay(snap: Partial<MarketSnapshot> | undefined): PairDisplay {
  return {
    volH1: snap?.volH1 ?? null,
    volH6: snap?.volH6 ?? null,
    volH24: snap?.volH24 ?? null,
    socials: snap?.socials ?? null,
  };
}

function remember<T>(key: string, value: T, fetchedAt: number): T {
  memory.set(key, { at: fetchedAt, value });
  return value;
}

function recall<T>(key: string, ttlMs: number): T | undefined {
  const hit = memory.get(key);
  if (!hit) return undefined;
  const age = Date.now() - hit.at;
  if (!Number.isFinite(age) || age < 0 || age > ttlMs) {
    memory.delete(key);
    return undefined;
  }
  return hit.value as T;
}

export async function cacheGet<T>(db: AppDb, key: string, ttlMs: number): Promise<T | undefined> {
  const local = recall<T>(key, ttlMs);
  if (local !== undefined) return local;
  const stored = await readCacheEntry<T>(db, key, ttlMs);
  if (stored == null) return undefined;
  return remember(key, stored.payload, stored.fetchedAt);
}

export async function cachePut(db: AppDb, key: string, value: unknown): Promise<void> {
  const fetchedAt = await writeCache(db, key, value);
  if (fetchedAt != null) remember(key, value, fetchedAt);
  else memory.delete(key);
}

async function acquireProvider(db: AppDb, provider: ProviderName, deadline:number): Promise<void> {
  const gate = providerGate(provider);
  const budget = gate === "helius" ? budgetPerMinute("rpc") : budgetPerMinute(provider);
  const gap = minGapMs(provider === "helius" ? "rpc" : provider);
  await enqueueProvider(gate, async () => {
    if(Date.now()>=deadline)throw new RateLimitError(provider,15_000,"pace");
    const used = await countGateCalls(db, gate, new Date(Date.now() - 60_000));
    const reserved = inFlight.get(gate) ?? 0;
    if (exceedsProviderBudget(used + reserved, budget)) {
      throw new RateLimitError(provider, 15_000, "budget");
    }
    const slot = await reserveProviderSlot(db, gate, gap, Math.max(0,Math.min(MAX_INLINE_WAIT_MS,deadline-Date.now())));
    if (!slot.ok) throw new RateLimitError(provider, slot.retryAfterMs, slot.reason);
    if (slot.waitMs > 0) await sleep(slot.waitMs);
    if(Date.now()>=deadline)throw new RateLimitError(provider,15_000,"pace");
    inFlight.set(gate, (inFlight.get(gate) ?? 0) + 1);
  });
}

function releaseProvider(provider: ProviderName): void {
  const gate = providerGate(provider);
  inFlight.set(gate, Math.max(0, (inFlight.get(gate) ?? 1) - 1));
}

export type ProviderInit = RequestInit & { timeoutMs?: number; deadline?: number; keyedFallback?: boolean; onHttpAttempt?: () => void };

export async function providerFetch(db: AppDb, provider: ProviderName, url: string, init?: ProviderInit): Promise<Response> {
  const deadline=init?.deadline??Number.MAX_SAFE_INTEGER;
  if(!Number.isFinite(deadline)||deadline<=Date.now())throw new RateLimitError(provider,15_000,"pace");
  const timeoutMs = init?.timeoutMs ?? 8_000;
  const rest = { ...(init ?? {}) };
  delete rest.timeoutMs;delete rest.deadline;delete rest.keyedFallback;delete rest.onHttpAttempt;
  await acquireProvider(db, provider,deadline);
  try {
    if(provider==="birdeye"||init?.keyedFallback){
      const cap=keyedFallbackCap();
      if(!cap)throw new RateLimitError(provider,15_000,"budget");
      const admitted=asRows(await db.execute(sql`INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
        VALUES(${provider},(clock_timestamp() AT TIME ZONE 'UTC')::date,1)
        ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
        WHERE provider_daily_admissions.admitted<${cap} RETURNING admitted`));
      if(admitted.length!==1)throw new RateLimitError(provider,15_000,"budget");
    }
    if(Date.now()>=deadline)throw new RateLimitError(provider,15_000,"pace");
    // After pacing, recheck persistent circuit for these optional providers.
    if(["coingecko","birdeye"].includes(provider)){
      const [state]=asRows<{open:boolean}>(await db.execute(sql`SELECT (backoff_until IS NULL OR backoff_until<=clock_timestamp()) AS open FROM provider_slots WHERE provider=${provider}`));
      if(state?.open!==true)throw new RateLimitError(provider,60_000,"http");
    }
    if(Date.now()>=deadline)throw new RateLimitError(provider,15_000,"pace");
    let response: Response;
    try {
      init?.onHttpAttempt?.();
      response = await fetch(url, {
        ...rest,
        signal: AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,deadline-Date.now()))),
        headers: {
          accept: "application/json",
          "user-agent": "KeelTracker/1.0",
          ...(rest.headers ?? {}),
        },
      });
    } catch (error) {
      await recordProviderCall(db, provider, 0);
      if(["coingecko","birdeye"].includes(provider))await noteProviderBackoff(db,provider,providerCooldown(0,null));
      const message = error instanceof Error ? error.message : "request failed";
      throw new Error(redactSecrets(message));
    }
    await recordProviderCall(db, provider, response.status);
    if (["coingecko","birdeye"].includes(provider)&&response.status!==429){const delay=providerCooldown(response.status,response.headers.get("retry-after"));if(delay)await noteProviderBackoff(db,provider,delay);}
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const wait = ["coingecko","birdeye"].includes(provider)?providerCooldown(429,response.headers.get("retry-after")):Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 20_000;
      await noteProviderBackoff(db, providerGate(provider), wait);
      throw new RateLimitError(provider, wait, "http");
    }
    return response;
  } finally {
    releaseProvider(provider);
  }
}

type DexToken = { address?: string; name?: string; symbol?: string };

export type DexPair = {
  chainId?:string;
  /** Local source receipt time, not a market trade timestamp. */
  receiptAt?:number;
  dexId?: string;
  baseToken?: DexToken;
  quoteToken?: DexToken;
  priceUsd?: string | null;
  liquidity?: { usd?: number | null } | null;
  fdv?: number | null;
  marketCap?: number | null;
  volume?: { m5?: number; h1?: number; h6?: number; h24?: number };
  txns?: {
    m5?: { buys?: number; sells?: number };
    h1?: { buys?: number; sells?: number };
  };
  priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
  pairCreatedAt?: number | string | null;
  pairAddress?: string | null;
  info?: {
    imageUrl?: string | null;
    header?: string | null;
    websites?: { url?: string | null }[] | null;
    socials?: { type?: string | null; url?: string | null }[] | null;
  } | null;
};

function socialsFromPairs(pairs: DexPair[]): TokenSocials | null {
  const socials = emptySocials();
  for (const pair of pairs) {
    for (const site of pair.info?.websites ?? []) {
      const url = httpsUrl(site?.url);
      if (url && !socials.website) socials.website = url;
    }
    for (const social of pair.info?.socials ?? []) {
      const url = httpsUrl(social?.url);
      const kind = (social?.type ?? "").toLowerCase();
      if (!url) continue;
      if (!socials.twitter && (kind.includes("twitter") || kind.includes("x"))) socials.twitter = url;
      else if (!socials.telegram && kind.includes("telegram")) socials.telegram = url;
      else if (!socials.website) socials.website = url;
    }
  }
  return hasStoredSocials(socials) ? socials : null;
}

function num(value: unknown): number | null {
  return asNumber(value);
}

/** Pump.fun mints have a fixed 1B supply. */
const PUMP_SUPPLY = 1_000_000_000;

/** MC of the chosen pair, else the MC another pair of the token reports, else price x 1B for a pump.fun mint (pump.amm pairs often omit it). */
function mcapOf(best: DexPair, pool: DexPair[], mint: string, price: number | null): Pick<MarketSnapshot,"mcapUsd"|"capOrigin"> {
  const own = num(best.marketCap) ?? num(best.fdv);
  if (own != null && own > 0) return {mcapUsd:own, capOrigin:num(best.marketCap)==null?"dexscreener.fdv":"dexscreener.marketCap"};
  return price != null && price > 0 && mint.endsWith("pump")
    ? {mcapUsd:price * PUMP_SUPPLY, capOrigin:"dexscreener.estimatedSupply"} : {mcapUsd:null};
}

export function snapshotFromPairs(mint: string, pairs: DexPair[]): MarketSnapshot {
  const related = pairs.filter(
    (pair) => (pair.chainId==null||pair.chainId==="solana")&&(pair.baseToken?.address === mint || pair.quoteToken?.address === mint),
  );
  if (related.length === 0) return emptySnapshot("dexscreener");
  const based = related.filter((pair) => pair.baseToken?.address === mint);
  if (based.length === 0) {
    // Quote-side token metadata is useful, but the other token's cap/price/volume/liq are not ours.
    const identity=related[0]?.quoteToken;
    return {...emptySnapshot("dexscreener"),pairCount:related.length,baseMint:null,symbol:blankToNull(identity?.symbol),name:blankToNull(identity?.name)};
  }
  const pool = based;
  const best = pool.reduce((left, right) =>
    (right.liquidity?.usd ?? 0) > (left.liquidity?.usd ?? 0) ? right : left,
  );
  const identity = best.baseToken?.address === mint ? best.baseToken : best.quoteToken;
  const price = best.baseToken?.address === mint ? num(best.priceUsd) : null;
  return {
    baseMint: mint,
    observedAt:best.receiptAt?new Date(best.receiptAt).toISOString():undefined,
    priceUsd: price,
    ...mcapOf(best, pool, mint, price),
    liqUsd: num(best.liquidity?.usd),
    volM5: num(best.volume?.m5),
    volH1: num(best.volume?.h1),
    volH6: num(best.volume?.h6),
    volH24: num(best.volume?.h24),
    buysM5: num(best.txns?.m5?.buys),
    sellsM5: num(best.txns?.m5?.sells),
    buysH1: num(best.txns?.h1?.buys),
    sellsH1: num(best.txns?.h1?.sells),
    pairCount: related.length,
    symbol: blankToNull(identity?.symbol) ?? identityText(related, mint, "symbol"),
    name: blankToNull(identity?.name) ?? identityText(related, mint, "name"),
    imageUrl: imageForBase(based),
    dexId: best.dexId ?? null,
    source: "dexscreener",
    socials: socialsFromPairs(based),
    priceChangeH1: num(best.priceChange?.h1),
    pairCreatedAt: pairCreatedIso([best]),
    poolAddress: blankToNull(best.pairAddress) ?? null,
  };
}

function pairCreatedIso(pairs: DexPair[]): string | null {
  let min: number | null = null;
  for (const pair of pairs) {
    const raw = pair.pairCreatedAt;
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Date.parse(raw) || Number(raw) : NaN;
    if (!Number.isFinite(n) || n <= 0) continue;
    const ms = n < 1e12 ? n * 1000 : n;
    if (min == null || ms < min) min = ms;
  }
  return min == null ? null : new Date(min).toISOString();
}

function profileUrl(value: unknown, host: "x.com" | "t.me"): string | null {
  const direct = httpsUrl(value);
  if (direct) return direct;
  if (typeof value !== "string") return null;
  const handle = value.trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,32}$/.test(handle)) return null;
  return `https://${host}/${handle}`;
}

function geckoSocials(attributes: Record<string, unknown>): TokenSocials | null {
  const socials = emptySocials();
  socials.twitter = profileUrl(attributes.twitter_handle, "x.com");
  socials.telegram = profileUrl(attributes.telegram_handle, "t.me");
  socials.website = Array.isArray(attributes.websites)
    ? (attributes.websites.map((site) => httpsUrl(site)).find((site): site is string => site != null) ?? null)
    : httpsUrl(attributes.websites);
  return hasStoredSocials(socials) ? socials : null;
}

function identityText(pairs: DexPair[], mint: string, key: "symbol" | "name"): string | null {
  for (const pair of pairs) {
    const token = pair.baseToken?.address === mint ? pair.baseToken : pair.quoteToken;
    const value = blankToNull(token?.[key]);
    if (value) return value;
  }
  return null;
}

/** Logos belong to the base token. A quote-side pair image is the other asset. */
function imageForBase(pairs: DexPair[]): string | null {
  const ordered = [...pairs].sort((left, right) => (right.liquidity?.usd ?? 0) - (left.liquidity?.usd ?? 0));
  for (const pair of ordered) {
    const image = httpsUrl(pair.info?.imageUrl);
    if (image) return image;
  }
  return null;
}

async function graduatedMints(db: AppDb, mints: string[]): Promise<Set<string>> {
  if (!mints.length) return new Set();
  try {
    const rows = asRows<{ mint: string }>(await db.execute(sql`SELECT mint FROM tokens WHERE graduated AND mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb))`));
    return new Set(rows.map((r) => r.mint));
  } catch {
    return new Set();
  }
}

/**
 * CRY-224: /tokens/v1 returns one pair per mint, sometimes the dead pumpfun curve pair of a graduated token.
 * For mints whose v1 answer is curve-only, read /latest/dex/tokens (all pairs) and use its non-curve pools.
 */
export async function preferGraduatedPools(db: AppDb, mints: string[], pairs: DexPair[],deadline=Date.now()+12_000): Promise<DexPair[]> {
  const received=Date.now();pairs=pairs.map(p=>({...p,receiptAt:p.receiptAt??received}));
  const curveOnly = mints.filter((m) => onlyPumpfunCurve(m, pairs));
  if (!curveOnly.length) return pairs;
  let latest: DexPair[] | null = null;
  try {
    const res = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/latest/dex/tokens/${curveOnly.join(",")}`, { timeoutMs: 6_000,deadline });
    if (res.ok) {const body=await res.json();const at=Date.now();latest=latestPairList<DexPair>(body).map(p=>({...p,receiptAt:at}));}
  } catch {
    latest = null;
  }
  const graduated = await graduatedMints(db, curveOnly);
  return replaceDeadCurvePairs(mints, pairs, latest, graduated);
}

export async function getDexSnapshots(db: AppDb, mints: string[], options?: {freshAfter?:Date;deadline?:number}): Promise<Map<string, MarketSnapshot>> {
  const deadline=options?.deadline??Date.now()+20_000;
  const unique = [...new Set(mints)].slice(0, 30);
  const out = new Map<string, MarketSnapshot>();
  const missing: string[] = [];
  // A batch needs one database cache read, not up to 30 serial network round trips.
  const keys = unique.map(m => 'dex:' + m);
  const cached = asRows<{cache_key:string;payload:MarketSnapshot;fetched_at:Date|string}>(await db.execute(sql`
    SELECT cache_key,payload,fetched_at FROM market_cache WHERE cache_key IN
    (SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
    AND fetched_at BETWEEN now()-interval '90 seconds' AND now()`));
  const cacheNow = Date.now();
  const byKey = new Map<string,MarketSnapshot>();
  for (const row of cached) {
    const mint = row.cache_key.slice(4), fetchedAt = new Date(row.fetched_at).getTime();
    if (!unique.includes(mint) || !Number.isFinite(fetchedAt) || fetchedAt <= 0 || fetchedAt > cacheNow || cacheNow-fetchedAt > 90_000) continue;
    const hit = row.payload, receipt = marketReceiptPatch(hit,mint,cacheNow).marketReceipt;
    // A partial but genuine source tuple retains explicit nulls; malformed or legacy
    // receipts, mismatched mint/source/pool/clocks, and all-empty rows are unknown.
    if (!receipt || receipt.receivedAt > fetchedAt || hit.baseMint!==mint || hit.source!==receipt.source ||
        (hit.poolAddress??null)!==receipt.pool || Date.parse(hit.observedAt??"")!==receipt.observedAt ||
        hit.volH1!==receipt.fields.volH1 || (hit.priceChangeH1??null)!==receipt.fields.changeH1 ||
        (receipt.fields.price===null&&receipt.fields.mc===null)) continue;
    byKey.set(row.cache_key,hit);
  }
  // A cached pumpfun curve reading is not trusted for a graduated token (it may be the dead curve pair).
  const cachedCurve = unique.filter((m) => {
    const hit = byKey.get('dex:' + m);
    return hit?.observedAt && (!options?.freshAfter || new Date(hit.observedAt)>=options.freshAfter) && isPumpfunCurveDex(hit.dexId);
  });
  const graduatedCached = await graduatedMints(db, cachedCurve);
  for (const mint of unique) {
    const key = 'dex:' + mint;
    const hit = byKey.get(key);
    if (hit?.observedAt && (!options?.freshAfter || new Date(hit.observedAt)>=options.freshAfter) && !graduatedCached.has(mint)) out.set(mint, hit);
    else missing.push(mint);
  }
  await guardQuotes(db,out,"dexscreener");
  missing.splice(0,missing.length,...unique.filter(mint=>!out.has(mint)));
  if (missing.length === 0) return out;
  const { reconcileSnapshots } = await import("@/lib/market-fallback");
  const fresh = new Map<string, MarketSnapshot>();
  let dexError: unknown = null;
  try {
    const response = await providerFetch(
      db,
      "dexscreener",
      `https://api.dexscreener.com/tokens/v1/solana/${missing.join(",")}`,{deadline},
    );
    if (!response.ok) throw new Error(`DexScreener HTTP ${response.status}`);
    const body = (await response.json()) as unknown;
    if (!Array.isArray(body)) throw new Error("DexScreener returned an unexpected payload");
    let pairs: DexPair[] = (body as DexPair[]).map(p=>({...p,receiptAt:Date.now()}));
    pairs = await preferGraduatedPools(db, missing, pairs,deadline);
    for (const mint of missing){const snap=snapshotFromPairs(mint,pairs);fresh.set(mint,stampSnapshotReceipt(snap,mint,"pool",snap.observedAt?Date.parse(snap.observedAt):Date.now()));}
  } catch (error) {
    dexError = error; // Dex down, 429 or bad payload: the fallback chain below takes over
  }
  // Second opinion for empty, curve-pair, diverging or partly null Dex answers (Jupiter, then stored GMGN). Never throws.
  await reconcileSnapshots(db, fresh, missing, dexError != null,deadline);
  await guardQuotes(db,fresh,"dexscreener");
  let usable = 0;
  for (const mint of missing) {
    const snap = fresh.get(mint);
    if (!snap) continue;
    if (dexError != null && snap.source === "dexscreener") continue; // nothing replaced the failed Dex read
    out.set(mint, snap);
    usable += 1;
  }
  const cacheRows = missing.flatMap(mint => out.has(mint) ? [{key:'dex:'+mint,payload:out.get(mint)}] : []);
  if (cacheRows.length) await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at)
    SELECT key,payload,now() FROM jsonb_to_recordset(${JSON.stringify(cacheRows)}::jsonb) AS q(key text,payload jsonb)
    ON CONFLICT(cache_key) DO UPDATE SET payload=EXCLUDED.payload,fetched_at=EXCLUDED.fetched_at
    WHERE market_cache.fetched_at > now() OR COALESCE(market_cache.payload->>'observedAt','') > ${new Date().toISOString()}
       OR COALESCE(market_cache.payload->>'observedAt','') <= COALESCE(EXCLUDED.payload->>'observedAt','')`);
  if (dexError != null && usable === 0) throw dexError;
  return out;
}

type JupiterPrice = { usdPrice?: number; liquidity?: number; decimals?: number };
type JupiterPriceObservation = { mint:string; priceUsd:number; liquidity:number|null; observedAt:string };

export async function getJupiterPrices(
  db: AppDb,
  mints: string[],deadline=Date.now()+12_000,
): Promise<Map<string, { priceUsd: number; liquidity: number | null; observedAt?: string }>> {
  const unique = [...new Set(mints)].slice(0, 50);
  const out = new Map<string, JupiterPriceObservation>();
  const missing: string[] = [];
  for (const mint of unique) {
    const hit = await cacheGet<JupiterPriceObservation>(db, `jup:${mint}`, 90_000);
    const at = hit?.observedAt ? Date.parse(hit.observedAt) : NaN, now=Date.now();
    if (hit?.mint===mint && Number.isFinite(at) && at>0 && at<=now && now-at<=90_000 &&
        typeof hit.priceUsd==="number"&&Number.isFinite(hit.priceUsd)&&hit.priceUsd>0&&
        (hit.liquidity===null||typeof hit.liquidity==="number"&&Number.isFinite(hit.liquidity)&&hit.liquidity>=0)) out.set(mint, hit);
    else missing.push(mint);
  }
  await guardQuotes(db,out,"jupiter");
  missing.splice(0,missing.length,...unique.filter(mint=>!out.has(mint)));
  if (missing.length === 0) return out;
  const headers: Record<string, string> = {};
  const apiKey = process.env.JUPITER_API_KEY?.trim();
  if (apiKey) headers["x-api-key"] = apiKey;
  const response = await providerFetch(db, "jupiter", `https://api.jup.ag/price/v3?ids=${missing.join(",")}`, {
    headers, deadline, keyedFallback: Boolean(apiKey),
  });
  if (!response.ok) throw new Error(`Jupiter HTTP ${response.status}`);
  const body = (await response.json()) as Record<string, JupiterPrice>;
  for (const mint of missing) {
    const row = body[mint];
    const price = num(row?.usdPrice),liq=num(row?.liquidity);
    // Response map key is the exact requested mint. Known zero liquidity remains zero.
    // An invalid/absent price is not a successful quote or a negative cache.
    const value = price == null || price<=0 ? null : { mint, priceUsd: price, liquidity: liq!=null&&liq>=0?liq:null, observedAt: new Date().toISOString() };
    if (value) {
      out.set(mint, value);

    }
  }
  const fresh=new Map(missing.flatMap(mint=>out.has(mint)?[[mint,out.get(mint)!] as const]:[]));
  await guardQuotes(db,fresh,"jupiter");
  for(const mint of missing){const value=fresh.get(mint);if(value){out.set(mint,value);await cachePut(db,`jup:${mint}`,value);}else out.delete(mint);}
  return out;
}

export type RugReport = {
  normalised: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
  topHolderPct: number | null;
  top10Pct: number | null;
  graphInsiders: number | null;
  rugged: boolean | null;
  lpLockedPct: number | null;
  insiderNetwork: boolean | null;
  /** Share of supply (0–100) held by RugCheck insider networks, capped by real top-holder balances. Null = unknown. */
  insiderSupplyPct: number | null;
  totalHolders: number | null;
  /** True when this came from the full /report (holders + insider networks), false for /report/summary. */
  full: boolean;
};

/**
 * Insider share of supply: Σ per network min(currentHolding / supply, what its k largest non-LP holders hold).
 * 0 when RugCheck found no insiders; null when unknown or inconsistent (over 100%).
 */
export function insiderSupplyPctOf(record: Record<string, unknown>): number | null {
  const nets = record.insiderNetworks ?? record.insider_networks;
  const insiders = num(record.graphInsidersDetected ?? record.graph_insiders_detected);
  const token = (record.token ?? {}) as Record<string, unknown>;
  const supply = num(token.supply);
  if (insiders === 0 && (!Array.isArray(nets) || nets.length === 0)) return 0;
  if (!Array.isArray(nets) || nets.length === 0 || supply == null || supply <= 0) return null;
  // Real balances of the largest non-LP holders: a network of k wallets can hold at most what the k largest
  // holders hold. RugCheck's currentHolding is NOT a clean balance (it equals tokenAmount received on many tokens:
  // e.g. a 7-wallet network "holding" 41.8% while the top 7 non-LP holders hold 19.8%), so it is capped by that.
  const holderPcts = nonLpHolderPcts(record);
  let held = 0;
  for (const n of nets) {
    if (!n || typeof n !== "object") continue;
    const row = n as Record<string, unknown>;
    let pct = ((num(row.currentHolding) ?? num(row.tokenAmount) ?? 0) / supply) * 100;
    const k = Math.max(1, Math.round(num(row.activeAccounts) ?? num(row.size) ?? 1));
    if (holderPcts.length) pct = Math.min(pct, topKBound(holderPcts, k));
    held += Math.max(0, pct);
  }
  // Over 100% of supply is impossible: the report is inconsistent, so the share is unknown (ratio fallback applies).
  if (!Number.isFinite(held) || held > 100) return null;
  return Math.round(held * 100) / 100;
}

/** Most any k wallets can hold: the k largest listed holders, then the smallest listed share for the rest. */
function topKBound(pcts: number[], k: number): number {
  let sum = 0;
  for (let i = 0; i < Math.min(k, pcts.length); i += 1) sum += pcts[i]!;
  if (k > pcts.length) sum += (k - pcts.length) * (pcts[pcts.length - 1] ?? 0);
  return sum;
}

function nonLpHolderPcts(record: Record<string, unknown>): number[] {
  const holders = record.topHolders ?? record.top_holders;
  if (!Array.isArray(holders)) return [];
  const lp = collectLpAddresses(record);
  const out: number[] = [];
  for (const item of holders) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (isLpHolder(row, lp)) continue;
    const pct = holderPct(row);
    if (pct != null && pct >= 0) out.push(pct);
  }
  return out.sort((x, y) => y - x);
}

const LP_HINT = /raydium|orca|meteora|pump\.fun|pumpswap|moonshot|whirlpool|lifinity|phoenix|openbook|amm|vault|authority|\blp\b|pool/i;

function asAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const address = value.trim();
  return address.length >= 32 ? address : null;
}

function collectLpAddresses(record: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  const take = (value: unknown) => {
    if (!value) return;
    if (typeof value === "string") {
      const address = asAddress(value);
      if (address) out.add(address);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) take(item);
      return;
    }
    if (typeof value === "object") {
      const row = value as Record<string, unknown>;
      for (const key of ["address", "pubkey", "mintLP", "mintLp", "lpMint", "liquidityA", "liquidityB", "tokenAccount", "owner"]) {
        const address = asAddress(row[key]);
        if (address) out.add(address);
      }
      take(row.lp);
      take(row.liquidity);
      take(row.pool);
    }
  };
  take(record.markets);
  take(record.marketsData);
  for (const addr of knownPoolAccounts(record.knownAccounts)) out.add(addr);
  for (const addr of PROTOCOL_VAULT_OWNERS) out.add(addr);
  return out;
}

/**
 * RugCheck's topHolders[].pct is already a percent (2.77 = 2.77%). The old `<= 1 → ×100`
 * turned every small holder (0.65%) into 65% and pushed stored top-10 values past 100%.
 */
export function holderPct(row: Record<string, unknown>): number | null {
  const raw = num(row.pct ?? row.percentage ?? row.percent ?? row.uiPercentage);
  if (raw == null) return null;
  return raw;
}

function isLpHolder(row: Record<string, unknown>, lp: Set<string>): boolean {
  const address = asAddress(row.address ?? row.owner ?? row.tokenAccount ?? row.wallet);
  const owner = asAddress(row.owner);
  if (address && lp.has(address)) return true;
  if (owner && lp.has(owner)) return true;
  const label = `${row.label ?? ""} ${row.name ?? ""} ${row.tag ?? ""} ${row.insiderType ?? ""}`;
  return LP_HINT.test(label);
}

/** Top-10 holder share excluding LP / known AMM accounts. */
export function top10ExclLp(record: Record<string, unknown>): number | null {
  const holders = record.topHolders ?? record.top_holders;
  if (!Array.isArray(holders) || holders.length === 0) return null;
  const lp = collectLpAddresses(record);
  let sum = 0;
  let counted = 0;
  for (const item of holders) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (isLpHolder(row, lp)) continue;
    const pct = holderPct(row);
    if (pct == null) continue;
    sum += pct;
    counted += 1;
    if (counted >= 10) break;
  }
  return counted > 0 ? Math.round(sum * 100) / 100 : null;
}

/**
 * RugCheck lpLockedPct is already a percent (0.5 = 0.5%), same as topHolders[].pct, so no
 * `<= 1 → ×100` rescale. The full report carries an object `tokenMeta` (name/symbol) next to
 * the `markets[]` array; the old code read tokenMeta first and never reached markets, so LP
 * lock was always null. Check direct, then tokenMeta, then markets[].lp, independently.
 */
export function lpLockedFrom(record: Record<string, unknown>): number | null {
  const pct = (v: unknown) => {
    const n = num(v);
    return n == null ? null : Math.max(0, Math.min(100, n));
  };
  const direct = pct(record.lpLockedPct ?? record.lp_locked_pct ?? record.lpLocked);
  if (direct != null) return direct;
  const meta = record.tokenMeta ?? record.token_meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    const row = meta as Record<string, unknown>;
    const nested = pct(row.lpLockedPct ?? row.lp_locked_pct ?? row.lpLocked);
    if (nested != null) return nested;
  }
  const markets = record.markets;
  if (Array.isArray(markets)) {
    const locks: number[] = [];
    for (const item of markets) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const lp = (row.lp ?? row.liquidity) as Record<string, unknown> | undefined;
      const val = pct(row.lpLockedPct ?? row.lp_locked_pct ?? lp?.lpLockedPct ?? lp?.lp_locked_pct);
      if (val != null) locks.push(val);
    }
    if (locks.length) return Math.max(...locks);
  }
  return null;
}

export function parseRugReport(body: unknown): RugReport {
  const record = (body ?? {}) as Record<string, unknown>;
  const normalised = num(record.score_normalised ?? record.scoreNormalised);
  const risks = Array.isArray(record.risks) ? record.risks : [];
  const names = risks.map((risk) => String((risk as { name?: string }).name ?? "").toLowerCase());
  const top10 = top10ExclLp(record);
  const known = normalised != null || names.length > 0 || typeof record.rugged === "boolean" || top10 != null;
  const ruggedFlag = typeof record.rugged === "boolean" ? record.rugged : names.some((name) => name.includes("rug"));
  const insiders = num(record.graphInsidersDetected ?? record.graph_insiders_detected ?? record.insiderNetworksDetected);
  return {
    normalised,
    mintRevoked: known ? !names.some((name) => name.includes("mint authority") || name.includes("mint enabled")) : null,
    freezeRevoked: known ? !names.some((name) => name.includes("freeze")) : null,
    topHolderPct: top10,
    top10Pct: top10,
    graphInsiders: insiders,
    rugged: known || typeof record.rugged === "boolean" ? ruggedFlag : null,
    lpLockedPct: lpLockedFrom(record),
    insiderNetwork: names.some((name) => name.includes("insider")) || (insiders != null && insiders > 0) ? true : known ? false : null,
    insiderSupplyPct: insiderSupplyPctOf(record),
    totalHolders: num(record.totalHolders ?? record.total_holders),
    full: Array.isArray(record.topHolders ?? record.top_holders),
  };
}

/** RugCheck's full-report endpoint hangs in bursts. Past this many timeouts in the window, skip it for a while. */
export const RUGCHECK_BREAKER_TIMEOUTS = 6;
export const RUGCHECK_BREAKER_WINDOW_S = 90;
const RUGCHECK_FULL_TIMEOUT_MS = 6_000;
const RUGCHECK_SUMMARY_TIMEOUT_MS = 5_000;

async function rugcheckTripped(db: AppDb): Promise<boolean> {
  try {
    const rows = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*) AS n FROM provider_calls
      WHERE provider = 'rugcheck' AND status = 0 AND created_at > now() - make_interval(secs => ${RUGCHECK_BREAKER_WINDOW_S})`));
    return (asNumber(rows[0]?.n) ?? 0) >= RUGCHECK_BREAKER_TIMEOUTS;
  } catch {
    return false;
  }
}

/** A summary-only report (no holders) is reused for 5 minutes, then the full report is tried again. */
const RUG_FULL_TTL_MS = 30 * 60_000;
const RUG_SUMMARY_TTL_MS = 5 * 60_000;

/**
 * RugCheck report. Full /report first (holders, insider networks); on timeout falls back to /report/summary
 * (score only) unless `fullOnly`. `fullOnly` is the holder re-fetch for Conf80 tokens waiting on holder data.
 */
export async function loadRug(db: AppDb, mint: string, options?: { fullOnly?: boolean }): Promise<RugReport | null> {
  const hit = await cacheGet<RugReport>(db, `rug:v4:${mint}`, RUG_FULL_TTL_MS);
  if (hit && hit.topHolderPct != null) return hit;
  if (!options?.fullOnly) {
    const summary = await cacheGet<RugReport>(db, `rug:sum:${mint}`, RUG_SUMMARY_TTL_MS);
    if (summary && summary.normalised != null) return summary;
  }
  // During an upstream hang, every timeout burns seconds of the shared queue budget: skip, the next recheck retries.
  if (await rugcheckTripped(db)) return null;
  let full: Response | null = null;
  try {
    full = await providerFetch(db, "rugcheck", `https://api.rugcheck.xyz/v1/tokens/${mint}/report`, { timeoutMs: RUGCHECK_FULL_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    full = null; // timeout / network error: fall back to the lighter summary endpoint
  }
  if (full?.status === 404) return null;
  if (full?.ok) {
    const report = parseRugReport(await full.json());
    await cachePut(db, report.full ? `rug:v4:${mint}` : `rug:sum:${mint}`, report);
    return report;
  }
  if (options?.fullOnly) return null;
  const summary = await providerFetch(db, "rugcheck", `https://api.rugcheck.xyz/v1/tokens/${mint}/report/summary`, { timeoutMs: RUGCHECK_SUMMARY_TIMEOUT_MS });
  if (summary.status === 404) return null;
  if (!summary.ok) throw new Error(`RugCheck HTTP ${summary.status}`);
  const report = parseRugReport(await summary.json());
  await cachePut(db, `rug:sum:${mint}`, report);
  return report;
}

export async function loadGecko(db: AppDb, mint: string,deadline=Date.now()+8_000): Promise<MarketSnapshot | null> {
  const hit = await cacheGet<MarketSnapshot>(db, `gecko:${mint}`, 3 * 60_000);
  if (hit?.observedAt) return hit;
  const response = await providerFetch(
    db,
    "geckoterminal",
    `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}`,{deadline},
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GeckoTerminal HTTP ${response.status}`);
  const body = (await response.json()) as {
    data?: { id?: string; attributes?: Record<string, unknown> };
  };
  const attributes = body.data?.attributes;
  if (!attributes || !(body.data?.id === "solana_"+mint || attributes.address === mint)) {
      return null;
  }
  const volume = (attributes.volume_usd ?? {}) as Record<string, unknown>;
  const snap: MarketSnapshot = {
    baseMint:mint,
    priceUsd: num(attributes.price_usd),
    capOrigin: num(attributes.market_cap_usd)!=null ? "geckoterminal.marketCap" : num(attributes.fdv_usd)!=null ? "geckoterminal.fdv" : undefined,
    mcapUsd: num(attributes.market_cap_usd) ?? num(attributes.fdv_usd),
    liqUsd: num(attributes.total_reserve_in_usd),
    volM5: num(volume.m5),
    volH1: num(volume.h1),
    volH6: num(volume.h6),
    volH24: num(volume.h24),
    buysM5: null,
    sellsM5: null,
    buysH1: null,
    sellsH1: null,
    pairCount: 1,
    symbol: blankToNull(typeof attributes.symbol === "string" ? attributes.symbol : null),
    name: blankToNull(typeof attributes.name === "string" ? attributes.name : null),
    imageUrl: httpsUrl(attributes.image_url),
    dexId: "geckoterminal",
    source: "geckoterminal",
    observedAt: new Date().toISOString(),
    socials: geckoSocials(attributes),
    priceChangeH1: null,
    pairCreatedAt: null,
  };
  const receipt=stampSnapshotReceipt(snap,mint,"token");
  await cachePut(db, `gecko:${mint}`, receipt);
  return receipt;
}

function applyPublicMeta(snap: MarketSnapshot, meta: PublicTokenMeta, allowPair: boolean): MarketSnapshot {
  const next: MarketSnapshot = {
    ...snap,
    symbol: snap.symbol ?? meta.symbol,
    name: snap.name ?? meta.name,
    imageUrl: snap.imageUrl ?? httpsUrl(meta.imageUrl),
  };
  if (allowPair && meta.observedAt && next.pairCount === 0 && (meta.priceUsd != null || meta.mcapUsd != null)) {
    next.priceUsd = next.priceUsd ?? meta.priceUsd;
    if (next.mcapUsd == null) next.capOrigin = meta.capOrigin;
    next.mcapUsd = next.mcapUsd ?? meta.mcapUsd;
    next.pairCount = 1;
    next.dexId = next.dexId ?? meta.source;
    next.source = meta.source;
    next.observedAt = meta.observedAt;
  }
  return next;
}

async function softJson(db: AppDb, provider: ProviderName, url: string,deadline=Date.now()+4_000): Promise<unknown | null> {
  try {
    const response = await providerFetch(db, provider, url, { timeoutMs: 4_000,deadline });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function pumpFrontendEnabled(): boolean {
  return process.env.PUMP_FRONTEND_ENABLED === "1";
}

export async function lookupPublicMetadata(db: AppDb, mint: string,deadline=Date.now()+8_000): Promise<PublicTokenMeta | null> {
  const hit = await cacheGet<PublicTokenMeta>(db, `meta:${mint}`, 10 * 60_000);
  if (hit) return hit;
  // pump.fun's frontend API answers 404 to every call from Vercel (154/154 in 24h), so it is
  // off unless PUMP_FRONTEND_ENABLED=1. Jupiter's free token search fills name/symbol/icon/price.
  const pump = pumpFrontendEnabled()
    ? parsePumpCoin(await softJson(db, "pump", `https://frontend-api-v3.pump.fun/coins/${encodeURIComponent(mint)}`,deadline))
    : null;
  const jupBody = await softJson(db, "jupiter_lite", `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`,deadline);
  const jupRow = Array.isArray(jupBody) ? jupBody.find((row) => (row as { id?: string } | null)?.id === mint) : null;
  const jup = parseJupiterToken(jupRow ?? null);
  // gmgn.ai's public web endpoint 403s every request from Vercel and was eating the
  // 140/hr openapi budget (same "gmgn" counter). GMGN data comes from the openapi step instead.
  const gmgn = parseGmgnToken(null);
  const merged = mergeMeta(mergeMeta(pump, jup), gmgn);
  if (!merged) return null;
  const stamped = { ...merged, observedAt: new Date().toISOString() };
  await cachePut(db, `meta:${mint}`, stamped);
  return stamped;
}

export async function loadMarket(db: AppDb, mint: string, allowGecko: boolean,deadline=Date.now()+20_000): Promise<MarketSnapshot> {
  const dex = await getDexSnapshots(db, [mint],{deadline});
  let snap = dex.get(mint) ?? emptySnapshot("dexscreener");
  if (Date.now()<deadline && snap.pairCount === 0 && allowGecko) {
    try {
      const fallback = await loadGecko(db, mint,deadline);
      if (fallback && (fallback.pairCount > 0 || fallback.priceUsd != null)) {
        snap = { ...fallback, socials: snap.socials ?? fallback.socials ?? null, symbol: fallback.symbol ?? snap.symbol, name: fallback.name ?? snap.name, imageUrl: fallback.imageUrl ?? snap.imageUrl };
      }
    } catch (error) {
      if (error instanceof RateLimitError) throw error;
    }
  }
  if (Date.now()<deadline && allowGecko && (snap.pairCount === 0 || !snap.symbol || !snap.name || !snap.imageUrl)) {
    try {
      const extra = await lookupPublicMetadata(db, mint,deadline);
      if (extra) snap = applyPublicMeta(snap, extra, snap.pairCount === 0);
    } catch (error) {
      if (error instanceof RateLimitError) throw error;
    }
  }
  if(snap!==dex.get(mint)) {const checked=await guardQuotes(db,new Map([[mint,snap]]),snap.source);return checked.get(mint)??emptySnapshot("quarantined");}
  return snap;
}

type RpcResponse<T> = { result?: T; error?: { message?: string; code?: unknown } };

export class RpcMethodError extends Error {
  constructor(readonly method: string, readonly code: number | null, message: string) {
    super(message);
    this.name = "RpcMethodError";
  }
}

async function rpc<T>(db: AppDb, method: string, params: unknown[],deadline=Date.now()+8_000, endpoint=rpcUrl(), onHttpAttempt?: () => void): Promise<T> {
  const response = await providerFetch(db, "rpc", endpoint, {
    method: "POST",deadline,onHttpAttempt,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const body = (await response.json()) as RpcResponse<T>;
  if (body.error) throw new RpcMethodError(method, typeof body.error.code === "number" && Number.isInteger(body.error.code) ? body.error.code : null, body.error.message || "RPC error");
  return body.result as T;
}

/** Raw account bytes (base64 decoded), or null when the account does not exist. One RPC credit. */
export async function getAccountData(db: AppDb, address: string,deadline=Date.now()+8_000): Promise<Buffer | null> {
  const result = await rpc<{ value?: { data?: [string, string] } | null } | null>(db, "getAccountInfo", [address, { encoding: "base64" }],deadline);
  const b64 = result?.value?.data?.[0];
  return b64 ? Buffer.from(b64, "base64") : null;
}

export async function getSignatures(db: AppDb, address: string, until: string | null, before?: string | null, limit = 40) {
  const config: { limit: number; until?: string; before?: string } = { limit: Math.max(1, Math.min(limit, 1000)) };
  if (until) config.until = until;
  if (before) config.before = before;
  const result = await rpc<{ signature: string; slot?: number; blockTime?: number | null; err?: unknown }[] | null>(
    db,
    "getSignaturesForAddress",
    [address, config],
  );
  // A null/malformed receipt cannot certify that the signature interval was exhausted.
  if (!Array.isArray(result)) throw new Error("Invalid signature page receipt");
  return result;
}

export async function getTransaction(db: AppDb, signature: string, endpoint?: string, onHttpAttempt?: () => void) {
  return rpc<unknown>(db, "getTransaction", [signature, PARSED_TX_CONFIG], undefined, endpoint, onHttpAttempt);
}

export async function getParsedTransaction(db: AppDb, signature: string, endpoint?: string, onHttpAttempt?: () => void) {
  return rpc<unknown>(db, "getParsedTransaction", [signature, PARSED_TX_METHOD_CONFIG], undefined, endpoint, onHttpAttempt);
}

export async function findExternalTrade(db: AppDb, mint: string, signature: string, wallet: string): Promise<ExternalTrade | null> {
  if (pumpFrontendEnabled()) {
    const pumpBody = await softJson(
      db,
      "pump",
      `https://frontend-api-v3.pump.fun/trades/all/${encodeURIComponent(mint)}?limit=40&offset=0`,
    );
    const pump = tradeFromRows(pumpBody, signature, wallet, mint, "pump.fun");
    if (pump) return pump;
  }
  const gmgnBody = await softJson(
    db,
    "gmgn",
    `https://gmgn.ai/defi/quotation/v1/trades/sol/${encodeURIComponent(mint)}?limit=30`,
  );
  return tradeFromRows(gmgnBody, signature, wallet, mint, "gmgn");
}

export async function tokenBalance(db: AppDb, wallet: string, mint: string): Promise<number> {
  const result = await rpc<{
    value?: { account?: { data?: { parsed?: { info?: { tokenAmount?: { uiAmount?: number | null } } } } } }[];
  } | null>(db, "getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed" }]);
  const accounts = result?.value ?? [];
  return accounts.reduce((sum, account) => sum + (account.account?.data?.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0);
}

/** On-chain mint/freeze authority (Helius RPC when keyed). Null authority = renounced. */
export async function mintAuthorities(db: AppDb, mint: string): Promise<{ mintRevoked: boolean | null; freezeRevoked: boolean | null }> {
  const hit = await cacheGet<{ mintRevoked: boolean | null; freezeRevoked: boolean | null }>(db, `auth:${mint}`, 30 * 60_000);
  if (hit) return hit;
  const result = await rpc<{ value?: { data?: { parsed?: { info?: { mintAuthority?: string | null; freezeAuthority?: string | null } } } } | null } | null>(
    db,
    "getAccountInfo",
    [mint, { encoding: "jsonParsed" }],
  );
  const info = result?.value?.data?.parsed?.info;
  if (!info) return { mintRevoked: null, freezeRevoked: null };
  const out = { mintRevoked: info.mintAuthority == null, freezeRevoked: info.freezeAuthority == null };
  await cachePut(db, `auth:${mint}`, out);
  return out;
}
