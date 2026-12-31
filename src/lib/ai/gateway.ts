import type {AppDb} from "@/lib/db";
import {reserveAiModel,backoffAiModel} from "./model-admission-db";
import { createGateway, generateText } from "ai";
import { callFreeLlmFallback, hasFreeLlmFallback } from "@/lib/ai/free-llm-fallback";
import type { AiVerdictBody } from "@/lib/ai/types";
import {
  gatewayConfigured,
  isUnsupportedModelError,
  MODEL_CALL_MIN_MS,
  MODEL_CALL_TIMEOUT_MS,
  modelChain,
  parseVerdictText,
  type VerdictConfig,
} from "@/lib/ai/verdict-logic";

export type ModelUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
};

export type VerdictCall =
  | { ok: true; verdict: AiVerdictBody; model: string; usage: ModelUsage }
  | { ok: false; reason: "missing_env" | "model_error" | "invalid_json" | "model_unsupported"; model: string | null };

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "error";
  return message.replace(/bearer\s+\S+/gi, "bearer [redacted]").replace(/[A-Za-z0-9_-]{30,}/g, "[redacted]").slice(0, 180);
}

/** Per-attempt model timeout, capped at 15s and by any remaining deadline. */
export function modelCallTimeoutMs(timeoutMs: number, deadlineMs?: number, now = Date.now()): number | null {
  const cap = Math.min(Math.max(0, timeoutMs), MODEL_CALL_TIMEOUT_MS);
  if (cap <= 0) return null;
  if (deadlineMs == null) return cap;
  const left = deadlineMs - now;
  if (left < MODEL_CALL_MIN_MS) return null;
  return Math.min(cap, left);
}

export function readUsage(body: unknown): ModelUsage {
  if (!body || typeof body !== "object") return { promptTokens: null, completionTokens: null, costUsd: null };
  const record = body as Record<string, unknown>;
  const usage = record.usage && typeof record.usage === "object" ? (record.usage as Record<string, unknown>) : {};
  const number = (value: unknown): number | null => {
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    promptTokens: number(usage.prompt_tokens ?? usage.input_tokens),
    completionTokens: number(usage.completion_tokens ?? usage.output_tokens),
    costUsd: number(usage.cost ?? usage.total_cost ?? record.cost),
  };
}

async function completeOnce(
  gw: ReturnType<typeof createGateway>,
  model: string,
  messages: ChatMessage[],
  timeoutMs: number,
): Promise<{ content: string; usage: ModelUsage } | { unsupported: true; message: string } | { failed: true; message: string }> {
  try {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const nonSystem = messages.filter((m) => m.role !== "system").map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));
    const res = await generateText({
      model: gw(model),
      system: system || undefined,
      messages: nonSystem,
      temperature: 0.2,
      maxRetries: 0,
      maxOutputTokens: 900,
      timeout: timeoutMs,
      abortSignal: AbortSignal.timeout(timeoutMs),
      providerOptions: {
        gateway: { tags: ["feature:ai-verdict"] },
        ...(model === "google/gemini-2.5-flash" ? { google: { thinkingConfig: { thinkingBudget: 0 } } } : {}),
      },
    });
    const gwMeta = (res.providerMetadata as { gateway?: { cost?: unknown } } | undefined)?.gateway;
    const rawCost = typeof gwMeta?.cost === "number" || typeof gwMeta?.cost === "string" ? Number(gwMeta.cost) : Number.NaN;
    const usage: ModelUsage = {
      promptTokens: res.usage?.inputTokens ?? null,
      completionTokens: res.usage?.outputTokens ?? null,
      costUsd: Number.isFinite(rawCost) ? rawCost : null,
    };
    return { content: res.text, usage };
  } catch (error) {
    const message = safeError(error);
    if (isUnsupportedModelError(message)) return { unsupported: true, message };
    return { failed: true, message };
  }
}

export async function requestVerdict(
  config: VerdictConfig,
  messages: { role: "system" | "user"; content: string }[],
  options: { db?:AppDb;fetchImpl?: typeof fetch; timeoutMs?: number; deadlineMs?: number } = {},
): Promise<VerdictCall> {
  const gwReady = gatewayConfigured(config);
  if (!gwReady && !hasFreeLlmFallback()) return { ok: false, reason: "missing_env", model: null };
  const gw = gwReady ? createGateway({...(config.apiKey ? {apiKey:config.apiKey}:{}),...(options.fetchImpl?{fetch:options.fetchImpl}:{})}) : null;
  const timeoutMs = options.timeoutMs ?? MODEL_CALL_TIMEOUT_MS;
  const chain = gw ? modelChain(config.model) : [];
  if(options.db&&hasFreeLlmFallback()){
    const free=await callFreeLlmFallback({db:options.db,messages,timeoutMs,deadlineMs:options.deadlineMs});
    if(free.ok){const parsed=parseVerdictText(free.text);if(parsed.ok)return {ok:true,verdict:parsed.value,model:free.model,usage:{promptTokens:free.promptTokens,completionTokens:free.completionTokens,costUsd:0}};}
  }
  let sawUnsupported = false;
  let lastModel: string | null = null;
  for (const model of chain) {
    lastModel = model;
    const firstTimeout = modelCallTimeoutMs(timeoutMs, options.deadlineMs);
    if (firstTimeout == null) return { ok: false, reason: "model_error", model };
    if(options.db&&!await reserveAiModel(options.db,"vercel-ai-gateway",model))continue;
    const first = await completeOnce(gw!, model, messages, firstTimeout);
    if (options.db&&("unsupported" in first||"failed" in first))await backoffAiModel(options.db,"vercel-ai-gateway",model,/429/i.test(first.message));
    if ("unsupported" in first) {
      sawUnsupported = true;
      console.warn(`[keel] ai verdict model unsupported ${model.split("/").pop() ?? "model"}`);
      continue;
    }
    if ("failed" in first) {
      console.warn(`[keel] ai verdict model error ${model}: ${first.message}`);
      continue;
    }
    const parsed = parseVerdictText(first.content);
    if (parsed.ok) return { ok: true, verdict: parsed.value, model, usage: first.usage };
    const retryTimeout = modelCallTimeoutMs(timeoutMs, options.deadlineMs);
    if (retryTimeout == null) return { ok: false, reason: "invalid_json", model };
    const retryMessages: ChatMessage[] = [
      ...messages,
      { role: "assistant", content: first.content.slice(0, 2000) },
      { role: "user", content: `That was not valid. Validation: ${parsed.error}. Return only the JSON object.` },
    ];
    if(options.db&&!await reserveAiModel(options.db,"vercel-ai-gateway",model))return {ok:false,reason:"invalid_json",model};
    const second = await completeOnce(gw!, model, retryMessages, retryTimeout);
    if ("unsupported" in second) {
      sawUnsupported = true;
      continue;
    }
    if ("failed" in second) {
      console.warn(`[keel] ai verdict retry error ${model}: ${second.message}`);
      continue;
    }
    const again = parseVerdictText(second.content);
    if (again.ok) return { ok: true, verdict: again.value, model, usage: second.usage };
    return { ok: false, reason: "invalid_json", model };
  }
  if (!options.db&&hasFreeLlmFallback()) {
    const freeTimeout = modelCallTimeoutMs(timeoutMs, options.deadlineMs);
    if (freeTimeout != null) {
      const free = await callFreeLlmFallback({
        messages,
        temperature: 0.2,
        maxOutputTokens: 900,
        timeoutMs: freeTimeout,
        fetchImpl: options.fetchImpl,
      });
      if (free.ok) {
        const parsed = parseVerdictText(free.text);
        if (parsed.ok) {
          return {
            ok: true,
            verdict: parsed.value,
            model: free.model,
            usage: { promptTokens: free.promptTokens, completionTokens: free.completionTokens, costUsd: 0 },
          };
        }
        return { ok: false, reason: "invalid_json", model: free.model };
      }
      console.warn(`[keel] ai verdict free fallback error: ${free.error}`);
    }
  }
  return { ok: false, reason: sawUnsupported ? "model_unsupported" : "model_error", model: lastModel };
}
