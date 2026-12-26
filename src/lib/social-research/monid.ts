/**
 * Monid social-research calls.
 *
 * Primary X search & profile calls use Monid's verified $0.00 free endpoints:
 * - sft POST /free/x/search { query, limit: 10 } — $0.00
 * - sft POST /free/x/profile { handle } — $0.00
 * - sft POST /free/reddit/search { query, limit: 10 } — $0.00
 *
 * Paid routes (TikHub, AnyAPI, EveryInfra, Crawl4AI, LiteScrape) are kept only behind
 * MONID_ALLOW_PAID_FALLBACK=1 so workspace budget exhaustion cannot silently burn credits.
 */
import { MONID_LIST_PRICES } from "./types";

const BASE = "https://api.monid.ai/v1";

export type MonidCall = {
  provider: string;
  endpoint: string;
  input: Record<string, unknown>;
  maxCost: number;
  listPrice: number;
};

export type MonidResult = { output: unknown; costUsd: number };

export function monidPaidFallbackEnabled(): boolean {
  return process.env.MONID_ALLOW_PAID_FALLBACK === "1";
}

/** Primary X search via Monid $0.00 free route (sft /free/x/search). */
export function xSearchCall(query: string): MonidCall {
  return {
    provider: "sft",
    endpoint: "/free/x/search",
    input: { query: query.trim().slice(0, 300), limit: 10 },
    maxCost: 0,
    listPrice: 0,
  };
}

/** Optional paid X search fallback via AnyAPI (only used when MONID_ALLOW_PAID_FALLBACK=1). */
export function xSearchFallbackCall(query: string): MonidCall {
  return {
    provider: "anyapi",
    endpoint: "/twitter.search",
    input: { query, queryType: "Latest", max_cost_usd: 0.001 },
    maxCost: 0.001,
    listPrice: 0.00055,
  };
}

/** Free Reddit search via Monid $0.00 route (sft /free/reddit/search). */
export function redditSearchFreeCall(query: string): MonidCall {
  return {
    provider: "sft",
    endpoint: "/free/reddit/search",
    input: { query: query.trim().slice(0, 300), limit: 10 },
    maxCost: 0,
    listPrice: 0,
  };
}

export function userAboutCall(username: string): MonidCall {
  return {
    provider: "everyinfra",
    endpoint: "/twitter/user_about",
    input: { username },
    maxCost: 0.001,
    listPrice: MONID_LIST_PRICES.userAbout,
  };
}

/** Primary X profile lookup via Monid $0.00 free route (sft /free/x/profile). */
export function xProfileCall(username: string): MonidCall {
  return {
    provider: "sft",
    endpoint: "/free/x/profile",
    input: { handle: username.replace(/^@/, "").trim().slice(0, 200) },
    maxCost: 0,
    listPrice: 0,
  };
}

export function xTweetsCall(username: string): MonidCall {
  return {
    provider: "crawl4ai",
    endpoint: "/x/user-tweets",
    input: { username, limit: 10, timeout: 15 },
    maxCost: 0.0002,
    listPrice: MONID_LIST_PRICES.xTweets,
  };
}

export function telegramPostsCall(channel: string): MonidCall {
  return {
    provider: "litescrape",
    endpoint: "/telegram/posts",
    input: { channel, timeout: 20 },
    maxCost: 0.0002,
    listPrice: MONID_LIST_PRICES.tgPosts,
  };
}

export function telegramSearchCall(keyword: string): MonidCall {
  return {
    provider: "everyinfra",
    endpoint: "/telegram/search",
    input: { keyword, limit: 10 },
    maxCost: 0.0006,
    listPrice: MONID_LIST_PRICES.tgSearch,
  };
}

function readCost(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const cost = (body as { cost?: unknown }).cost;
  if (typeof cost === "number" && Number.isFinite(cost)) return cost;
  if (typeof cost === "string" && cost.trim() && Number.isFinite(Number(cost))) return Number(cost);
  if (!cost || typeof cost !== "object") return null;
  const value = (cost as { value?: unknown }).value ?? (cost as { amount?: unknown }).amount;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && Number.isFinite(Number(value))) return Number(value);
  if (value && typeof value === "object" && typeof (value as { value?: unknown }).value === "number") {
    return (value as { value: number }).value;
  }
  return null;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "error";
  return message.replace(/bearer\s+\S+/gi, "bearer [redacted]").replace(/[A-Za-z0-9_-]{30,}/g, "[redacted]").slice(0, 180);
}

export async function runMonid(key: string, call: MonidCall, fetchImpl: typeof fetch = fetch, timeoutMs = 20_000): Promise<MonidResult> {
  let response: Response;
  try {
    response = await fetchImpl(`${BASE}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ provider: call.provider, endpoint: call.endpoint, maxCost: call.maxCost, input: call.input }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      redirect: "error",
    });
  } catch (error) {
    throw new Error(safeError(error));
  }
  // Monid's $0 free routes (e.g. sft /free/x/search) return HTTP 404 when no results match.
  if (response.status === 404) {
    const missing = (await response.json().catch(() => null)) as { providerResponse?: { httpStatus?: number } } | null;
    if (missing?.providerResponse?.httpStatus === 404) {
      return { output: null, costUsd: 0 };
    }
    throw new Error("Monid returned HTTP 404");
  }
  if (response.status !== 200 && response.status !== 202) throw new Error(`Monid returned HTTP ${response.status}`);
  type RunBody = { status?: string; runId?: string; id?: string; output?: unknown; providerResponse?: { httpStatus?: number; error?: unknown } };
  let body = (await response.json()) as RunBody;
  const pending = (b: RunBody) => ["RUNNING", "PENDING", "QUEUED", "STARTED", "IN_PROGRESS"].includes(String(b.status ?? "").toUpperCase());
  if (response.status === 202 || pending(body)) {
    const runId = body.runId ?? body.id;
    if (!runId || !/^[\w-]{1,120}$/.test(runId)) throw new Error("Monid run still pending without a run id");
    const deadline = Date.now() + timeoutMs;
    let done = false;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      let poll: Response;
      try {
        poll = await fetchImpl(`${BASE}/runs/${runId}`, {
          method: "GET",
          headers: { authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(Math.max(1_000, Math.min(timeoutMs, deadline - Date.now()))),
          cache: "no-store",
          redirect: "error",
        });
      } catch (error) {
        throw new Error(safeError(error));
      }
      if (poll.status === 202) continue;
      if (poll.status !== 200) throw new Error(`Monid returned HTTP ${poll.status}`);
      body = (await poll.json()) as RunBody;
      if (!pending(body)) { done = true; break; }
    }
    if (!done) throw new Error("Monid run timed out");
  }
  if (body.status === "BLOCKED") throw new Error("Monid blocked the call. The workspace budget or balance stopped it.");
  if (body.status !== "COMPLETED") throw new Error(`Monid status ${body.status ?? "unknown"}`);
  const httpStatus = body.providerResponse?.httpStatus;
  if (httpStatus === 404 && call.maxCost === 0) return { output: null, costUsd: 0 };
  if (httpStatus != null && (httpStatus < 200 || httpStatus >= 300)) throw new Error(`Provider returned HTTP ${httpStatus}`);
  const cost = readCost(body);
  return { output: body.output ?? null, costUsd: cost != null && cost >= 0 ? cost : call.listPrice };
}
