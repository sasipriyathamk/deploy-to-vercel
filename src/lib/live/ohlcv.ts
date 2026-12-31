import type { AppDb } from "@/lib/db/index";
import { validBirdeyeMint } from "@/lib/provider-failure.mjs";
import { providerFetch } from "@/lib/market";

/** One candle. `t` is the bucket start in ms; `bucketMs` is the bucket length. */
export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

export type OhlcvRequest = { timeframe: "minute" | "hour"; aggregate: number; limit: number; bucketMs: number };

const FRAMES: { timeframe: "minute" | "hour"; aggregate: number; bucketMs: number }[] = [
  { timeframe: "minute", aggregate: 1, bucketMs: 60_000 },
  { timeframe: "minute", aggregate: 5, bucketMs: 300_000 },
  { timeframe: "minute", aggregate: 15, bucketMs: 900_000 },
  { timeframe: "hour", aggregate: 1, bucketMs: 3_600_000 },
  { timeframe: "hour", aggregate: 4, bucketMs: 14_400_000 },
];

/** GeckoTerminal returns at most 1000 candles per call, newest first. Use the finest bucket that still reaches `sinceMs`. */
export function ohlcvRequest(sinceMs: number, nowMs: number): OhlcvRequest {
  const span = Math.max(0, nowMs - sinceMs);
  for (const f of FRAMES) {
    const needed = Math.ceil(span / f.bucketMs) + 2;
    if (needed <= 1000) return { ...f, limit: Math.max(3, needed) };
  }
  const last = FRAMES[FRAMES.length - 1]!;
  return { ...last, limit: 1000 };
}

const finitePos = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/** Oldest-first candles from a GeckoTerminal ohlcv payload. Malformed rows are dropped. */
export function parseOhlcv(body: unknown): Candle[] {
  const list = (body as { data?: { attributes?: { ohlcv_list?: unknown } } } | null)?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const byTime = new Map<number, Candle>();
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [ts, o, h, l, c, v] = row as unknown[];
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) continue;
    if (!finitePos(o) || !finitePos(h) || !finitePos(l) || !finitePos(c)) continue;
    byTime.set(ts * 1000, { t: ts * 1000, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v: typeof v === "number" && Number.isFinite(v) ? v : 0 });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** A one-bucket wick more than 10x above both open and close is a bad print, not a tradable high. */
export const MAX_WICK_MULTIPLE = 10;

export function candleHigh(c: Candle): number {
  const body = Math.max(c.o, c.c);
  return c.h > body * MAX_WICK_MULTIPLE ? body : c.h;
}

/** Highest candle high among candles that overlap [sinceMs, now] (strictAfter: candles starting at/after sinceMs). Null when none qualify. */
export function peakSince(candles: Candle[], sinceMs: number, bucketMs: number, opts?: { strictAfter?: boolean }): { high: number; at: number } | null {
  let best: { high: number; at: number } | null = null;
  for (const c of candles) {
    if (opts?.strictAfter ? c.t < sinceMs : c.t + bucketMs <= sinceMs) continue;
    const high = candleHigh(c);
    if (best == null || high > best.high) best = { high, at: c.t };
  }
  return best;
}

export type OhlcvResult = { candles: Candle[]; request: OhlcvRequest } | { missing: true };

/**
 * One GeckoTerminal OHLCV call for a pool, USD price of `mint`. Returns `{ missing: true }` on 404
 * (pool not indexed, e.g. a bonding-curve-only token). A 429 surfaces as RateLimitError from providerFetch.
 */
function birdeyeInterval(req: OhlcvRequest): string {
  if (req.timeframe === "minute") {
    if (req.aggregate <= 1) return "1m";
    if (req.aggregate <= 5) return "5m";
    return "15m";
  }
  return req.aggregate <= 1 ? "1H" : "4H";
}

function parseBirdeyeOhlcv(body: unknown): Candle[] {
  const items = (body as { data?: { items?: unknown } } | null)?.data?.items;
  if (!Array.isArray(items)) return [];
  const byTime = new Map<number, Candle>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const ts = Number(row.unixTime);
    const o = Number(row.o), h = Number(row.h), l = Number(row.l), c = Number(row.c), v = Number(row.v ?? 0);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (!finitePos(o) || !finitePos(h) || !finitePos(l) || !finitePos(c)) continue;
    byTime.set(ts * 1000, { t: ts * 1000, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v: Number.isFinite(v) ? v : 0 });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/**
 * OHLCV fetch with automatic free-key fallbacks:
 *   1. GeckoTerminal (keyless primary)
 *   2. CoinGecko Demo Onchain OHLCV (COINGECKO_API_KEY, 100 RPM)
 *   3. Birdeye OHLCV by mint (BIRDEYE_API_KEY, <=1 RPS, works even without pool address)
 */
export async function fetchPoolOhlcv(db: AppDb, pool: string, mint: string, sinceMs: number, nowMs = Date.now(), deadline?:number): Promise<OhlcvResult> {
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error("invalid OHLCV mint");
  const request = ohlcvRequest(sinceMs, nowMs);
  const canFetch=()=>deadline==null||Date.now()+1_000<deadline;
  if(!canFetch())throw new Error("OHLCV deadline");
  let primaryErr: unknown = null;
  let primaryMissing = false;

  try {
    const url =
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/${request.timeframe}` +
      `?aggregate=${request.aggregate}&limit=${request.limit}&currency=usd&token=${encodeURIComponent(mint)}`;
    const response = await providerFetch(db, "geckoterminal", url, { timeoutMs: 8_000, deadline, headers: { accept: "application/json;version=20230302" } });
    if (response.ok) {
      const candles = parseOhlcv(await response.json());
      if (candles.length > 0) return { candles, request };
    } else if (response.status === 404) {
      primaryMissing = true;
    } else {
      primaryErr = new Error(`GeckoTerminal OHLCV HTTP ${response.status}`);
    }
  } catch (err) {
    primaryErr = err;
  }

  // Fallback 1: CoinGecko Demo Onchain OHLCV (100 RPM)
  const cgKey = process.env.COINGECKO_API_KEY?.trim();
  if (cgKey && pool && canFetch()) {
    try {
      const cgUrl =
        `https://api.coingecko.com/api/v3/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/${request.timeframe}` +
        `?aggregate=${request.aggregate}&limit=${request.limit}&currency=usd&token=${encodeURIComponent(mint)}`;
      const res = await providerFetch(db, "coingecko", cgUrl, {
        timeoutMs: 8_000, deadline,
        headers: { accept: "application/json", "x-cg-demo-api-key": cgKey },
      });
      if (res.ok) {
        const candles = parseOhlcv(await res.json());
        if (candles.length > 0) return { candles, request };
      }
    } catch {
      // fall through to Birdeye
    }
  }

  // Fallback 2: Birdeye OHLCV by mint (<= 1 RPS)
  const beKey = process.env.BIRDEYE_API_KEY?.trim();
  if (beKey && validBirdeyeMint(mint) && canFetch()) {
    try {
      const type = birdeyeInterval(request);
      const timeFrom = Math.max(0, Math.floor(sinceMs / 1000) - Math.ceil(request.bucketMs / 1000));
      const timeTo = Math.ceil(nowMs / 1000);
      const beUrl =
        `https://public-api.birdeye.so/defi/ohlcv?address=${encodeURIComponent(mint)}&type=${type}&time_from=${timeFrom}&time_to=${timeTo}`;
      const res = await providerFetch(db, "birdeye", beUrl, {
        timeoutMs: 8_000, deadline,
        headers: { accept: "application/json", "X-API-KEY": beKey, "x-chain": "solana" },
      });
      if (res.ok) {
        const candles = parseBirdeyeOhlcv(await res.json());
        if (candles.length > 0) return { candles, request };
      }
    } catch {
      // fall through to original result
    }
  }

  if (primaryMissing) return { missing: true };
  if (primaryErr) throw primaryErr;
  return { candles: [], request };
}
