/** Server-side AI commentary for the forecast verdict banner (CRY-212).
 *  Calls Vercel AI Gateway through the AI SDK, caches per mint + input hash, and fails soft.
 *  Never writes to the database. The gateway credential stays server-side.
 */
import { createGateway, generateText } from "ai";
import { getDatabase } from "@/lib/db/index";
import { aiGatewayAuthToken, logAiUsage } from "@/lib/ai/usage-log";
import { unstable_cache } from "next/cache";
import type { TokenForecastV3 } from "./compute-v3";
import {
  commentaryCacheKey,
  commentaryInput,
  computeVerdict,
  templateCommentary,
  validateCommentary,
  type CommentaryInput,
  type Verdict,
} from "./verdict";

export const COMMENTARY_MODEL = process.env.FORECAST_COMMENTARY_MODEL?.trim() || "google/gemini-2.5-flash";
/** Tried in order when the primary fails fast (e.g. the free-tier limit of 5 requests/min per model) or returns rejected text. */
export const COMMENTARY_FALLBACK_MODELS = ["openai/gpt-4.1-mini", "openai/gpt-4o-mini"];
export const COMMENTARY_MODEL_LABEL: Record<string, string> = {
  "google/gemini-3-flash": "Gemini 3 Flash",
  "google/gemini-3.5-flash": "Gemini 3.5 Flash",
  "google/gemini-2.5-flash": "Gemini 2.5 Flash",
  "google/gemini-3.5-flash-lite": "Gemini 3.5 Flash Lite",
  "openai/gpt-5.4-mini": "GPT-5.4 Mini",
  "openai/gpt-4.1-mini": "GPT-4.1 Mini",
  "openai/gpt-4o-mini": "GPT-4o Mini",
  "google/gemini-2.5-flash-lite": "Gemini 2.5 Flash Lite",
};
/** Hard timeout for the gateway call; after this the deterministic template is shown. */
export const COMMENTARY_TIMEOUT_MS = 4_000;
/** Cache TTL: regenerate after 45 minutes even if inputs are unchanged. */
export const COMMENTARY_TTL_S = 45 * 60;

export interface Commentary {
  text: string;
  source: "ai" | "cache" | "template";
  model: string | null;
  modelLabel: string | null;
}

const SYSTEM = `You are Keel's forecast commentator. You write for crypto traders (often memecoin traders) reading a token page, in plain English a beginner can follow.

Input: a JSON summary of the "Risk-First Forecast" card, plus a verdict already decided by fixed rules:
- ALERT: high crash risk, OR the token is in a deep active dip that has not reclaimed its prior high (see verdictReason). Tone: warning. Posture: skip or very small size, get out fast on any pop.
- CAUTIOUS: moderate or uncertain risk. Tone: careful. Posture: small size, don't assume dips recover.
- CHILL: low crash risk, but no validated upside signal. Tone: calm. Meaning: relatively stable, but don't expect a moonshot.
- CONFIDENT: low crash risk AND the intel >= 3 wallets upside signal is active. Tone: measured confidence. It is a probability edge, never a guarantee or a buy call.

Write 2-3 short sentences (under 520 characters total) that tell the reader:
1) what the risk picture means, citing the 6h crash chance and/or 6h survival chance;
2) how to treat dips;
3) realistic upside and a practical posture.

How to read the JSON:
- crashRiskDrop70Pct = chance of a drop of 70% or more within 1h / 6h / 24h. The 24h figure is drifting and low confidence; avoid relying on it.
- dipRecovery = null means no confirmed dip of 25%+ is recorded, so say nothing specific about dip recovery odds. If present, historicalReturnToPriorHighPct is the historical share of dips that deep that climbed back to the prior high, and medianRecoveryMin is the typical time. If status is "already reclaimed prior high", say this token already reclaimed its prior high after the dip.
- drawdownFromLockPct = how far below the lock market cap similar tokens sat at their lowest point: typical = median token, worst10pct = the unlucky 10%, best10pct = the luckiest 10%. These are NOT dip-recovery rates. Write them as positive percentages, e.g. "similar tokens typically fell 75% below lock within 6h" (never "-75% below").
- intelUpsideSignal: the only validated upside signal. If active, historical2xRatePct vs base2xRatePct shows the edge. If inactive, say there is no validated upside signal. 2x/3x at lock is otherwise not predictable.
- expectedWaves = average number of pump waves; around 1 means usually one pump.

Rules:
- Never contradict or soften the verdict, and never call the token safe.
- Only cite numbers that appear in the JSON, copied as written. Never invent or recompute numbers (do not round 23.9 to 24).
- If a number you cite, or the 6h crash estimate, has confidence "low", say it is low confidence.
- Probabilities and historical rates only. No price targets, no dollar amounts.
- No "buy" or "sell" instructions.
- Say "crash" only for the 70%-drop risk; call drawdowns "fell" or "dropped".
- If verdictReason mentions an active dip, explain that dip: its depth and the historical share of dips that deep that returned to the prior high (e.g. "it is in an 80% dip and only 9% of dips this deep recovered").
- Read intelUpsideSignal.active carefully: if true, the upside signal IS active; if false, there is no validated upside signal.
- If dipRecovery is null, simply say no confirmed dip is recorded yet, or use the drawdown numbers; do not say data is missing.
- Plain text only, no markdown, no lists, no headings. Do not start with the verdict label.`;

type CacheEntry = { text: string; model: string; at: number };
class CommentaryUnavailable extends Error {}
const mem = new Map<string, CacheEntry>();
const MEM_MAX = 2000;
/** After a failure, don't retry the gateway for the same key for 2 minutes (avoid hammering on errors). */
const failUntil = new Map<string, number>();

function gatewayAuthToken(): string | null {
  // Prefer Vercel OIDC (auto-injected on deployments), then KEEL_AI_API_KEY (AI_GATEWAY_API_KEY returns 401).
  return aiGatewayAuthToken();
}

async function callOne(gw: ReturnType<typeof createGateway>, model: string, input: CommentaryInput, budgetMs: number, mint: string): Promise<CacheEntry | null> {
  const started = Date.now();
  try {
    const res = await generateText({
      model: gw(model),
      instructions: SYSTEM,
      prompt: JSON.stringify(input),
      temperature: 0.2,
      maxRetries: 0,
      timeout: budgetMs,
      abortSignal: AbortSignal.timeout(budgetMs),
      providerOptions: {
        gateway: { tags: ["feature:forecast-commentary"] },
        // Thinking adds ~250 tokens and can eat the whole output budget; keep it off for latency and cost.
        ...(model === "google/gemini-2.5-flash" ? { google: { thinkingConfig: { thinkingBudget: 0 } } } : {}),
      },
      maxOutputTokens: 400,
    });
    const text = res.text.replace(/\s+/g, " ").replace(/[*_#`]/g, "").trim();
    const bad = validateCommentary(text, input);
    const u = res.usage;
    const cost = (res.providerMetadata?.gateway as { cost?: unknown } | undefined)?.cost;
    const parsedCost = typeof cost === "number" || typeof cost === "string" ? Number(cost) : Number.NaN;
    console.log("[forecast-commentary]", JSON.stringify({
      model, ms: Date.now() - started, inTok: u?.inputTokens ?? null, outTok: u?.outputTokens ?? null,
      reasoningTok: u?.outputTokenDetails?.reasoningTokens ?? null, cost: cost ?? null, rejected: bad,
    }));
    void getDatabase()
      .then((h) => logAiUsage(h.db, {
        feature: "forecast-commentary",
        mint,
        model,
        promptTokens: u?.inputTokens ?? null,
        completionTokens: u?.outputTokens ?? null,
        costUsd: Number.isFinite(parsedCost) ? parsedCost : null,
        ok: !bad,
      }))
      .catch(() => {});
    if (bad) return null;
    return { text, model, at: Date.now() };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "error";
    console.warn("[forecast-commentary] gateway failed", model, msg.replace(/bearer\s+\S+/gi, "bearer [redacted]").slice(0, 160), `${Date.now() - started}ms`);
    return null;
  }
}

async function callModel(input: CommentaryInput, mint: string): Promise<CacheEntry | null> {
  const token = gatewayAuthToken();
  const gw = createGateway(token ? { apiKey: token } : {});
  const deadline = Date.now() + COMMENTARY_TIMEOUT_MS;
  for (const model of [COMMENTARY_MODEL, ...COMMENTARY_FALLBACK_MODELS]) {
    const left = deadline - Date.now();
    if (left < 800) break;
    const e = await callOne(gw, model, input, left, mint);
    if (e) return e;
  }
  return null;
}

function memo(key: string, entry: CacheEntry) {
  if (mem.size >= MEM_MAX) {
    const first = mem.keys().next().value;
    if (first) mem.delete(first);
  }
  mem.set(key, entry);
}

/** Generate (or reuse) the commentary for one token's forecast. Always resolves; never throws. */
export async function loadCommentary(f: TokenForecastV3): Promise<{ verdict: Verdict; commentary: Commentary } | null> {
  const verdict = computeVerdict(f);
  if (!verdict) return null;
  const input = commentaryInput(f, verdict);
  const key = commentaryCacheKey(f.mint, input);
  const fallback = (): Commentary => ({ text: templateCommentary(f, verdict), source: "template", model: null, modelLabel: null });
  const ok = (e: CacheEntry, source: "ai" | "cache"): Commentary => ({
    text: e.text, source, model: e.model, modelLabel: COMMENTARY_MODEL_LABEL[e.model] ?? e.model,
  });

  const local = mem.get(key);
  if (local && Date.now() - local.at < COMMENTARY_TTL_S * 1000) return { verdict, commentary: ok(local, "cache") };
  if ((failUntil.get(key) ?? 0) > Date.now()) return { verdict, commentary: fallback() };

  try {
    // Shared Next.js data cache across serverless instances (no DB table needed).
    // Failures throw inside the cached function so a failed call is never stored for the TTL.
    const cached = unstable_cache(async () => {
      const e = await callModel(input, f.mint);
      if (!e) throw new CommentaryUnavailable();
      return e;
    }, ["forecast-commentary-v1", key], { revalidate: COMMENTARY_TTL_S });
    let entry: CacheEntry | null = null;
    try {
      entry = await cached();
    } catch {
      entry = null;
    }
    const source: "ai" | "cache" = "cache";
    if (!entry) {
      failUntil.set(key, Date.now() + 120_000);
      return { verdict, commentary: fallback() };
    }
    memo(key, entry);
    return { verdict, commentary: ok(entry, source) };
  } catch {
    return { verdict, commentary: fallback() };
  }
}
