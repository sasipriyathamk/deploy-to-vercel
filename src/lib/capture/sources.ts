/**
 * Network side of capture: one function per source, each returning a SourceResult
 * (status, HTTP code, reason, latency, lean raw, parsed). Never throws except for
 * RateLimitError, which callers turn into a deferred retry.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows, asJson } from "@/lib/db/rows";
import { countProviderCalls } from "@/lib/db/repo";
import { HOURLY_CAP, gmgnGet, GmgnError, getState, setState } from "@/lib/gmgn/step";
import { providerFetch, RateLimitError, redactSecrets } from "@/lib/market";
import type { ProviderName } from "@/lib/budgets";
import type { SourceId, SourceResult } from "@/lib/capture/fields";
import {
  SOL_MINT,
  dexPairsFor,
  leanDex,
  leanGmgnHolders,
  leanGmgnInfo,
  leanQuote,
  leanRugcheck,
  parseDex,
  parseDexOrders,
  parseGecko,
  parseGmgnCache,
  parseGmgnHolders,
  parseGmgnInfo,
  parseJupToken,
  parseQuote,
  parseQuotes,
  parseRugcheck,
  type QuoteOutcome,
} from "@/lib/capture/parsers";

function errText(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || /aborted|timeout/i.test(error.message)) return "timeout";
    return redactSecrets(error.message).slice(0, 160);
  }
  return "request failed";
}

function result(source: SourceId, partial: Omit<SourceResult, "source">): SourceResult {
  return { source, fetchedAt: new Date().toISOString(), ...partial };
}

type JsonOutcome = { ok: boolean; status: number; body: unknown; latencyMs: number; reason: string | null };

async function getJson(db: AppDb, provider: ProviderName, url: string, init?: RequestInit & { timeoutMs?: number }): Promise<JsonOutcome> {
  const started = Date.now();
  try {
    const res = await providerFetch(db, provider, url, { timeoutMs: 8_000, ...(init ?? {}) });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    const latencyMs = Date.now() - started;
    if (!res.ok) return { ok: false, status: res.status, body, latencyMs, reason: `HTTP ${res.status}` };
    if (body == null) return { ok: false, status: res.status, body, latencyMs, reason: "non-JSON body" };
    return { ok: true, status: res.status, body, latencyMs, reason: null };
  } catch (error) {
    if (error instanceof RateLimitError) {
      if (error.reason === "http") {
        return { ok: false, status: 429, body: null, latencyMs: Date.now() - started, reason: "HTTP 429 (rate limited)" };
      }
      throw error;
    }
    return { ok: false, status: 0, body: null, latencyMs: Date.now() - started, reason: errText(error) };
  }
}

// ---------------- DexScreener (batched, ≤30 mints) ----------------

export async function fetchDexBatch(db: AppDb, mints: string[]): Promise<Map<string, SourceResult>> {
  const out = new Map<string, SourceResult>();
  const unique = [...new Set(mints)];
  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30);
    const res = await getJson(db, "dexscreener", `https://api.dexscreener.com/tokens/v1/solana/${chunk.join(",")}`);
    for (const mint of chunk) {
      if (!res.ok || !Array.isArray(res.body)) {
        out.set(mint, result("dex", { status: "error", http: res.status, reason: res.reason ?? "unexpected payload", latencyMs: res.latencyMs }));
        continue;
      }
      const pairs = dexPairsFor(mint, res.body);
      out.set(mint, result("dex", { status: "ok", http: res.status, latencyMs: res.latencyMs, parsed: parseDex(mint, pairs), raw: leanDex(pairs) }));
    }
  }
  return out;
}

export async function fetchGecko(db: AppDb, mint: string): Promise<SourceResult> {
  const res = await getJson(db, "geckoterminal", `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}?include=top_pools`);
  if (res.status === 404) return result("gecko", { status: "ok", http: 404, latencyMs: res.latencyMs, parsed: { price_usd__why: "GeckoTerminal: token not indexed (404)" } });
  if (!res.ok) return result("gecko", { status: "error", http: res.status, reason: res.reason, latencyMs: res.latencyMs });
  return result("gecko", { status: "ok", http: res.status, latencyMs: res.latencyMs, parsed: parseGecko(mint, res.body), raw: res.body });
}

// ---------------- Jupiter tokens v2 (batched, ≤100 mints) ----------------

export async function fetchJupBatch(db: AppDb, mints: string[]): Promise<Map<string, SourceResult>> {
  const out = new Map<string, SourceResult>();
  const unique = [...new Set(mints)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const res = await getJson(db, "jupiter_lite", `https://lite-api.jup.ag/tokens/v2/search?query=${chunk.join(",")}`, { timeoutMs: 10_000 });
    const rows = Array.isArray(res.body) ? (res.body as { id?: string }[]) : [];
    for (const mint of chunk) {
      if (!res.ok) {
        out.set(mint, result("jup", { status: "error", http: res.status, reason: res.reason, latencyMs: res.latencyMs }));
        continue;
      }
      const row = rows.find((r) => r?.id === mint) ?? null;
      out.set(mint, result("jup", { status: "ok", http: res.status, latencyMs: res.latencyMs, parsed: parseJupToken(row), raw: row }));
    }
  }
  return out;
}

// ---------------- Jupiter sell quotes ($500 / $1k / $5k) ----------------

export const EXIT_SIZES_USD = [500, 1000, 5000];

/** Raw token amount worth `usd` at `priceUsd` (integer string, no float exponent). */
export function quoteAmount(usd: number, priceUsd: number, decimals: number): string {
  const tokens = usd / priceUsd;
  const scaled = BigInt(Math.max(1, Math.floor(tokens * 10 ** Math.min(decimals, 9))));
  return (decimals > 9 ? scaled * BigInt(10) ** BigInt(decimals - 9) : scaled).toString();
}

export async function fetchQuotes(db: AppDb, mint: string, priceUsd: number | null, decimals: number | null): Promise<SourceResult> {
  if (priceUsd == null || !(priceUsd > 0)) {
    return result("jup_quote", { status: "ok", reason: "no price", parsed: {} });
  }
  const dec = decimals ?? 6;
  const outcomes: QuoteOutcome[] = [];
  const raws: unknown[] = [];
  let latency = 0;
  let lastHttp: number | null = null;
  let hardError: string | null = null;
  for (const usd of EXIT_SIZES_USD) {
    const amount = quoteAmount(usd, priceUsd, dec);
    const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${mint}&outputMint=${SOL_MINT}&amount=${amount}&slippageBps=5000&restrictIntermediateTokens=false`;
    const res = await getJson(db, "jupiter_lite", url, { timeoutMs: 8_000 });
    latency += res.latencyMs;
    lastHttp = res.status;
    if (res.status === 429 || res.status === 0) {
      hardError = res.reason;
      outcomes.push({ usd, impactPct: null, noRoute: false, error: res.reason });
      break;
    }
    const parsed = parseQuote(res.body, res.status);
    outcomes.push({ usd, ...parsed });
    raws.push({ usd, ...(leanQuote(res.body) as object) });
    // A smaller size with no route means bigger sizes have none either.
    if (parsed.noRoute) {
      for (const bigger of EXIT_SIZES_USD.filter((s) => s > usd)) outcomes.push({ usd: bigger, impactPct: null, noRoute: true });
      break;
    }
  }
  const parsedFields = parseQuotes(outcomes);
  const anyValue = Object.keys(parsedFields).some((k) => !k.endsWith("__why"));
  if (!anyValue && hardError) return result("jup_quote", { status: "error", http: lastHttp, reason: hardError, latencyMs: latency, raw: raws });
  return result("jup_quote", { status: "ok", http: lastHttp, latencyMs: latency, parsed: parsedFields, raw: raws });
}

// ---------------- RugCheck full report ----------------

export async function fetchRugcheck(db: AppDb, mint: string): Promise<SourceResult> {
  const res = await getJson(db, "rugcheck", `https://api.rugcheck.xyz/v1/tokens/${mint}/report`, { timeoutMs: 12_000 });
  if (res.status === 404) return result("rugcheck", { status: "ok", http: 404, latencyMs: res.latencyMs, parsed: { holder_count__why: "RugCheck: token not found (404)" } });
  if (!res.ok) return result("rugcheck", { status: "error", http: res.status, reason: res.reason, latencyMs: res.latencyMs });
  return result("rugcheck", { status: "ok", http: res.status, latencyMs: res.latencyMs, parsed: parseRugcheck(mint, res.body), raw: leanRugcheck(res.body) });
}

// ---------------- DexScreener paid orders ----------------

export async function fetchDexOrders(db: AppDb, mint: string): Promise<SourceResult> {
  const res = await getJson(db, "dexscreener", `https://api.dexscreener.com/orders/v1/solana/${mint}`);
  if (!res.ok) return result("dex_orders", { status: "error", http: res.status, reason: res.reason, latencyMs: res.latencyMs });
  return result("dex_orders", { status: "ok", http: res.status, latencyMs: res.latencyMs, parsed: parseDexOrders(res.body), raw: res.body });
}

// ---------------- GMGN (shared hourly cap with Keel's GMGN step) ----------------

/** Calls per hour capture may spend; the rest of HOURLY_CAP stays with Keel's own GMGN step. */
export const CAPTURE_GMGN_HOURLY = Math.max(0, Number(process.env.CAPTURE_GMGN_HOURLY ?? 40) || 40);
const GMGN_HEADROOM = 15;
const GMGN_GAP_MS = 1_300;
let lastGmgnAt = 0;

export type GmgnGate = { ok: boolean; reason: string | null };

export async function gmgnGate(db: AppDb): Promise<GmgnGate> {
  if (!process.env.GMGN_API_KEY?.trim()) return { ok: false, reason: "no GMGN key configured" };
  const paused = Number(await getState(db, "paused_until"));
  if (Number.isFinite(paused) && paused > Date.now()) return { ok: false, reason: `GMGN 429 pause until ${new Date(paused).toISOString()}` };
  const hour = new Date(Date.now() - 3_600_000);
  const total = await countProviderCalls(db, "gmgn", hour);
  if (total >= HOURLY_CAP - GMGN_HEADROOM) return { ok: false, reason: `GMGN hourly cap (${total}/${HOURLY_CAP} used)` };
  const mineRows = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM capture_sources
    WHERE source IN ('gmgn_info', 'gmgn_holders') AND http_status IS NOT NULL AND fetched_at >= ${hour.toISOString()}::timestamptz`));
  if(mineRows[0]?.n==null||!Number.isSafeInteger(Number(mineRows[0].n))||Number(mineRows[0].n)<0||!Number.isSafeInteger(total)||total<0)
    return {ok:false,reason:"GMGN cap evidence unavailable"};
  const mine=Number(mineRows[0].n);
  if (mine >= CAPTURE_GMGN_HOURLY) return { ok: false, reason: `capture GMGN budget (${mine}/${CAPTURE_GMGN_HOURLY} this hour)` };
  return { ok: true, reason: null };
}

async function gmgnCall(db: AppDb, path: string, query: Record<string, string>): Promise<{ data: Record<string, unknown> | null; status: number; reason: string | null; latencyMs: number }> {
  const key = process.env.GMGN_API_KEY?.trim() ?? "";
  const wait = lastGmgnAt + GMGN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGmgnAt = Date.now();
  const started = Date.now();
  try {
    const raw=process.env.KEEL_CAPTURE_GMGN_DAILY_CAP??"0",cap=/^\d{1,3}$/.test(raw)?Number(raw):0;
    if(cap<=0||cap>100)return {data:null,status:0,reason:"GMGN capture paid cap disabled",latencyMs:0};
    const rows=asRows(await db.execute(sql`INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
      VALUES('gmgn-capture',(clock_timestamp() AT TIME ZONE 'UTC')::date,1)
      ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
      WHERE provider_daily_admissions.admitted<${cap} RETURNING admitted`));
    if(rows.length!==1)return {data:null,status:0,reason:"GMGN capture daily cap",latencyMs:0};
    const data = await gmgnGet(db, key, path, query);
    return { data, status: 200, reason: null, latencyMs: Date.now() - started };
  } catch (error) {
    if (error instanceof GmgnError) {
      if (error.status === 429 && error.resetAt) {
        await setState(db, "paused_until", String(Math.max(error.resetAt, Date.now() + 5_000))).catch(() => undefined);
      }
      return { data: null, status: error.status, reason: error.status === 429 ? "HTTP 429 (rate limited)" : error.message, latencyMs: Date.now() - started };
    }
    return { data: null, status: 0, reason: errText(error), latencyMs: Date.now() - started };
  }
}

export async function fetchGmgnInfo(db: AppDb, mint: string): Promise<SourceResult> {
  const gate = await gmgnGate(db);
  if (!gate.ok) return result("gmgn_info", { status: "error", reason: gate.reason, http: null });
  const r = await gmgnCall(db, "/v1/token/info", { chain: "sol", address: mint });
  if (!r.data) return result("gmgn_info", { status: "error", http: r.status, reason: r.reason, latencyMs: r.latencyMs });
  return result("gmgn_info", { status: "ok", http: r.status, latencyMs: r.latencyMs, parsed: parseGmgnInfo(r.data), raw: leanGmgnInfo(r.data) });
}

export async function fetchGmgnHolders(db: AppDb, mint: string): Promise<SourceResult> {
  const gate = await gmgnGate(db);
  if (!gate.ok) return result("gmgn_holders", { status: "error", reason: gate.reason, http: null });
  const r = await gmgnCall(db, "/v1/market/token_top_holders", { chain: "sol", address: mint, limit: "30" });
  if (!r.data) return result("gmgn_holders", { status: "error", http: r.status, reason: r.reason, latencyMs: r.latencyMs });
  return result("gmgn_holders", { status: "ok", http: r.status, latencyMs: r.latencyMs, parsed: parseGmgnHolders(r.data), raw: leanGmgnHolders(r.data) });
}

export async function readGmgnCache(db: AppDb, mint: string): Promise<SourceResult> {
  const rows = asRows<{ gmgn: unknown; gmgn_at: unknown }>(await db.execute(sql`SELECT gmgn, gmgn_at FROM tokens WHERE mint = ${mint}`));
  const row = rows[0];
  // gmgn_at is also advanced after unsuccessful fetches to throttle retries.
  // Only the timestamp embedded in the successfully retained payload can date the evidence.
  const payload=asJson<Record<string,unknown>>(row?.gmgn);
  const at=typeof payload?.at==="number"&&Number.isFinite(payload.at)?payload.at:null;
  if(at==null||at<=0||at>Date.now())return result("gmgn_cache",{status:"ok",parsed:{},reason:"no timestamped GMGN cache"});
  const stamp=new Date(at).toISOString();
  if(Date.now()-at>30*60_000)return {...result("gmgn_cache",{status:"ok",parsed:{},reason:`stale GMGN cache ${stamp}; not used as current evidence`}),fetchedAt:stamp};
  return {...result("gmgn_cache",{status:"ok",parsed:parseGmgnCache(payload),raw:null,reason:`cached ${stamp}`}),fetchedAt:stamp};
}
