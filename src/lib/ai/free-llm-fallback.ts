import type {AppDb} from "@/lib/db";
import {reserveAiModel,backoffAiModel} from "./model-admission-db";
/**
 * Free LLM fallback chain (Groq -> OpenRouter :free) used only when the primary AI Gateway fails
 * (quota exhaustion, 429, or outage). Never prints or logs secret values.
 */
export type FreeLlmMessage = { role: "system" | "user" | "assistant"; content: string };

export type FreeLlmResult =
  | {
      ok: true;
      text: string;
      model: string;
      promptTokens: number | null;
      completionTokens: number | null;
      costUsd: number;
    }
  | { ok: false; error: string };

const GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
] as const;

const OPENROUTER_FREE_MODELS = [
  "z-ai/glm-5.3:free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
] as const;

function safeErr(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .replace(/[A-Za-z0-9_-]{30,}/g, "[redacted]")
    .slice(0, 180);
}

type OpenAiChatResp = {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
};

async function callOpenAiCompatible(opts: {
  url: string;
  apiKey: string;
  model: string;
  providerPrefix: "groq" | "openrouter";
  messages: FreeLlmMessage[];
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
  fetchImpl: typeof fetch;
  db?:AppDb;
}): Promise<FreeLlmResult> {
  if(opts.db&&!await reserveAiModel(opts.db,opts.providerPrefix,opts.model))return {ok:false,error:"Model cap or cooldown"};
  try {
    const res = await opts.fetchImpl(opts.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "Content-Type": "application/json",
        ...opts.extraHeaders,
      },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        temperature: opts.temperature,
        max_tokens: opts.maxOutputTokens,
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
      cache: "no-store",
      redirect: "error",
    });
    const body = (await res.json().catch(() => null)) as OpenAiChatResp | null;
    if (!res.ok) {
      if(opts.db)await backoffAiModel(opts.db,opts.providerPrefix,opts.model,res.status===429);
      return {
        ok: false,
        error: `${opts.providerPrefix}/${opts.model} HTTP ${res.status}${body?.error?.message ? ": " + body.error.message.slice(0, 100) : ""}`,
      };
    }
    const text = body?.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) {
      return { ok: false, error: `${opts.providerPrefix}/${opts.model} empty response` };
    }
    return {
      ok: true,
      text,
      model: `${opts.providerPrefix}/${opts.model}`,
      promptTokens: typeof body?.usage?.prompt_tokens === "number" ? body.usage.prompt_tokens : null,
      completionTokens: typeof body?.usage?.completion_tokens === "number" ? body.usage.completion_tokens : null,
      costUsd: 0,
    };
  } catch (err) {
    if(opts.db)await backoffAiModel(opts.db,opts.providerPrefix,opts.model);
    return { ok: false, error: `${opts.providerPrefix}/${opts.model}: ${safeErr(err)}` };
  }
}

export function hasFreeLlmFallback(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim());
}

/**
 * Tries Groq free models first, then OpenRouter :free models.
 * Returns the first non-empty text response, or a combined error string if all fail.
 */
export async function callFreeLlmFallback(input: {
  system?: string;
  prompt?: string;
  messages?: FreeLlmMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  db?:AppDb;
  deadlineMs?:number;
}): Promise<FreeLlmResult> {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!groqKey && !openRouterKey) {
    return { ok: false, error: "No free LLM fallback keys configured (GROQ_API_KEY / OPENROUTER_API_KEY)." };
  }

  const messages: FreeLlmMessage[] = input.messages
    ? input.messages
    : [
        ...(input.system ? [{ role: "system" as const, content: input.system }] : []),
        ...(input.prompt ? [{ role: "user" as const, content: input.prompt }] : []),
      ];

  const temperature = input.temperature ?? 0.2;
  const maxOutputTokens = input.maxOutputTokens ?? 900;
  const timeoutMs = Math.max(1, Math.min(input.timeoutMs ?? 15_000, 25_000));
  const deadline=input.deadlineMs??Date.now()+timeoutMs;
  if(!input.db&&!input.fetchImpl)return {ok:false,error:"Model admission DB unavailable"};
  const fetchImpl = input.fetchImpl ?? fetch;
  const errors: string[] = [];

  if (groqKey) {
    for (const model of GROQ_MODELS) {
      if(Date.now()>=deadline)break;
      const res = await callOpenAiCompatible({
        url: "https://api.groq.com/openai/v1/chat/completions",
        apiKey: groqKey,
        model,
        providerPrefix: "groq",
        messages,
        temperature,
        maxOutputTokens,
        timeoutMs:Math.max(1,Math.min(timeoutMs,deadline-Date.now())),
        db:input.db,fetchImpl,
      });
      if (res.ok) return res;
      errors.push(res.error);
    }
  }

  if (openRouterKey) {
    for (const model of OPENROUTER_FREE_MODELS) {
      if(Date.now()>=deadline)break;
      const res = await callOpenAiCompatible({
        url: "https://openrouter.ai/api/v1/chat/completions",
        apiKey: openRouterKey,
        model,
        providerPrefix: "openrouter",
        messages,
        temperature,
        maxOutputTokens,
        timeoutMs:Math.max(1,Math.min(timeoutMs,deadline-Date.now())),
        db:input.db,extraHeaders: {
          "HTTP-Referer": "https://www.pipzo.app",
          "X-Title": "Pipzo V1",
        },
        fetchImpl,
      });
      if (res.ok) return res;
      errors.push(res.error);
    }
  }

  return { ok: false, error: errors.join(" | ").slice(0, 320) || "Free LLM fallback failed" };
}
