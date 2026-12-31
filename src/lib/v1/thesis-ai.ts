import {reserveAiModel,backoffAiModel} from "@/lib/ai/model-admission-db";
import { callFreeLlmFallback } from "@/lib/ai/free-llm-fallback";
/**
 * Pipzo V1 Market-Cap-Independent Thesis & Ceiling Reasoning.
 *
 * COST & SAFETY:
 * - Strictly reuses the existing V0.1 AI verdict gate (PIPZO_V01_AI_VERDICT_ENABLED),
 *   model (google/gemini-2.5-flash), and shared daily cap (40 calls/day on pipzo_v01_verdict).
 * - Does NOT raise caps or add new paid cron calls.
 * - Stores thesis_score + realistic ceiling range inside pipzo.ai_verdicts.raw_json.v1_thesis
 *   so V0.1 and V1 share one table and never duplicate calls.
 */
import { createHash } from "node:crypto";
import { generateText } from "ai";
import { z } from "zod";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { aiGatewayClient, countTodayFeatureCalls, logAiUsage } from "@/lib/ai/usage-log";
import { usd } from "@/lib/ui/format";
import {
  EST_COST_PER_CALL_USD,
  PIPZO_V01_AI_FEATURE,
  PIPZO_V01_DEFAULT_DAILY_CAP,
  PIPZO_V01_FALLBACK_MODEL,
  PIPZO_V01_PRIMARY_MODEL,
  getV01AiCostEstimate,
  isV01AiVerdictEnabled,
} from "@/lib/v01/ai-verdict";
import { loadV01TokenDetail } from "@/lib/v01/data";
import type { V1ThesisRead } from "./types";

const V1ThesisSchema = z.object({
  thesis_score: z.number().int().min(0).max(100),
  ceiling_low_usd: z.number().min(5_000).max(5_000_000_000),
  ceiling_high_usd: z.number().min(10_000).max(10_000_000_000),
  ceiling_reasoning: z.string().min(15).max(700),
  verdict: z.enum(["STRONG", "WATCH", "CAUTIOUS", "AVOID"]),
  conviction: z.number().int().min(0).max(100),
  summary: z.string().min(10).max(600),
  story_arc: z.string().min(10).max(900),
  bull_points: z.array(z.string().max(220)).max(5),
  risk_flags: z.array(z.string().max(220)).max(5),
  next_watch: z.string().min(5).max(350),
});

export function formatCeilingRange(low: number | null, high: number | null): string | null {
  if (low == null || high == null || low <= 0 || high <= 0) return null;
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  return `${usd(lo)} – ${usd(hi)}`;
}

export function extractV1ThesisFromRow(row: Record<string, unknown>): V1ThesisRead | null {
  const raw = row.raw_json && typeof row.raw_json === "object" ? (row.raw_json as Record<string, unknown>) : null;
  const v1 = raw?.v1_thesis && typeof raw.v1_thesis === "object" ? (raw.v1_thesis as Record<string, unknown>) : null;
  const verdictRaw = String(row.verdict ?? "WATCH").toUpperCase();
  const verdict = (["STRONG", "WATCH", "CAUTIOUS", "AVOID"].includes(verdictRaw) ? verdictRaw : "WATCH") as V1ThesisRead["verdict"];

  const thesisScore = asNumber(v1?.thesis_score) ?? asNumber(row.conviction);
  const ceilingLowUsd = asNumber(v1?.ceiling_low_usd);
  const ceilingHighUsd = asNumber(v1?.ceiling_high_usd);
  const reasoning = String(v1?.ceiling_reasoning ?? row.summary ?? "").trim();
  if (!reasoning) return null;

  return {
    thesisScore: thesisScore != null ? Math.round(thesisScore) : null,
    ceilingLowUsd,
    ceilingHighUsd,
    ceilingLabel: formatCeilingRange(ceilingLowUsd, ceilingHighUsd),
    reasoning,
    verdict,
    conviction: asNumber(row.conviction),
    model: String(row.model ?? PIPZO_V01_PRIMARY_MODEL),
    createdAt: asDate(row.created_at)?.getTime() ?? Date.now(),
    isQualitativeUnbacktested: true,
  };
}

export async function batchLoadLatestV1Theses(db: AppDb, mints: string[]): Promise<Map<string, V1ThesisRead>> {
  const out = new Map<string, V1ThesisRead>();
  if (!mints.length) return out;
  const mintList = sql.join(mints.map((m) => sql`${m}`), sql`, `);
  const rows = asRows<Record<string, unknown>>(
    await db.execute(sql`
      SELECT DISTINCT ON (mint) mint, created_at, model, verdict, conviction, summary, raw_json
      FROM pipzo.ai_verdicts
      WHERE mint IN (${mintList})
      ORDER BY mint, created_at DESC
    `),
  );
  for (const r of rows) {
    const parsed = extractV1ThesisFromRow(r);
    if (parsed) out.set(String(r.mint), parsed);
  }
  return out;
}

const SYSTEM_PROMPT = [
  "You are Pipzo V1 Thesis & Ceiling Analyst for Solana memecoins.",
  "CRITICAL RULE: Score the narrative/thesis INDEPENDENTLY of current market cap.",
  "Do NOT anchor to current market cap when judging whether the thesis is strong or what realistic ceiling it could reach.",
  "Ask: if this meme/narrative catches real CT/Solana attention, what is a realistic market-cap ceiling range (ceiling_low_usd to ceiling_high_usd) and WHY?",
  "Be brutally realistic: generic copycats/spam cap at $20K–$150K (thesis_score 15–40); decent topical memes cap at $200K–$1.5M (45–68); genuinely sticky/viral original narratives cap at $2M–$25M+ (70–90).",
  "Every token eventually dies — also note where it could fail. Probabilities & reasoning only, never financial advice.",
  "Return ONLY valid JSON matching the exact schema.",
].join(" ");

export async function generateV1ThesisVerdict(
  db: AppDb,
  mint: string,
  trigger: "manual" | "latest" = "manual",
): Promise<{ ok: true; thesis: V1ThesisRead } | { ok: false; status: number; error: string }> {
  if (!isV01AiVerdictEnabled()) {
    const est = await getV01AiCostEstimate(db);
    return {
      ok: false,
      status: 503,
      error: `AI thesis/verdict is OFF (PIPZO_V01_AI_VERDICT_ENABLED != true). Est cost ~${est.estCostPerCallUsd}/call on ${est.model}, cap ${est.dailyCap}/day.`,
    };
  }
  const client = aiGatewayClient();
  if (!client) return { ok: false, status: 503, error: "AI Gateway key not configured." };

  const todayCalls = await countTodayFeatureCalls(db, PIPZO_V01_AI_FEATURE).catch(() => 0);
  const dailyCap = Number.isFinite(PIPZO_V01_DEFAULT_DAILY_CAP) ? PIPZO_V01_DEFAULT_DAILY_CAP : 40;
  if (todayCalls >= dailyCap) {
    return { ok: false, status: 429, error: `Shared daily cap reached (${todayCalls}/${dailyCap} calls today).` };
  }

  const data = await loadV01TokenDetail(db, mint, { readOnly: false });
  if (!data) return { ok: false, status: 404, error: "Token not found" };

  const t = data.detail.item;
  const lines = [
    `TOKEN: ${t.symbol} (${t.name ?? "unnamed"}) | Mint: ${mint}`,
    "NOTE: Current market cap is intentionally omitted from the thesis prompt so you judge the narrative & realistic ceiling independently.",
    data.socialReport?.narrative ? `SOCIAL NARRATIVE: ${data.socialReport.narrative}` : null,
    data.life?.thesis ? `LIFECYCLE THESIS: ${data.life.thesis}` : null,
    data.pumpTheses.items.length
      ? "PUBLISHED THESES:\n" + data.pumpTheses.items.slice(0, 6).map((x) => "- " + JSON.stringify(x).slice(0, 260)).join("\n")
      : "PUBLISHED THESES: none",
    `HOLDERS: ${data.detail.holders ?? "?"} | SMART: ${data.smartCount ?? "?"} | KOL: ${data.kolCount ?? "?"}`,
    'Return ONLY JSON: {"thesis_score":0-100,"ceiling_low_usd":number,"ceiling_high_usd":number,"ceiling_reasoning":"...","verdict":"STRONG|WATCH|CAUTIOUS|AVOID","conviction":0-100,"summary":"...","story_arc":"...","bull_points":["..."],"risk_flags":["..."],"next_watch":"..."}',
  ].filter(Boolean).join("\n\n");

  const inputsHash = createHash("sha256").update("v1:" + lines).digest("hex").slice(0, 24);
  const models = [PIPZO_V01_PRIMARY_MODEL, PIPZO_V01_FALLBACK_MODEL];
  let lastErr = "AI call failed";

  for (const model of models) {
    if(!await reserveAiModel(db,"vercel-ai-gateway",model))continue;
    const t0 = Date.now();
    try {
      const res = await generateText({
        maxRetries:0,
        model: client(model),
        system: SYSTEM_PROMPT,
        prompt: lines,
        temperature: 0.25,
        maxOutputTokens: 900,
      });
      const text = res.text.trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
      const parsed = V1ThesisSchema.parse(JSON.parse(text));
      const pt = res.usage?.inputTokens ?? null;
      const ct = res.usage?.outputTokens ?? null;
      const costUsd = pt != null && ct != null ? Math.round(((pt * 0.3 + ct * 2.5) / 1_000_000) * 100000) / 100000 : EST_COST_PER_CALL_USD;

      await logAiUsage(db, {
        feature: PIPZO_V01_AI_FEATURE,
        model,
        mint,
        promptTokens: pt,
        completionTokens: ct,
        costUsd,
        ok: true,
      });

      const rawJson = {
        ...parsed,
        v1_thesis: {
          thesis_score: parsed.thesis_score,
          ceiling_low_usd: parsed.ceiling_low_usd,
          ceiling_high_usd: parsed.ceiling_high_usd,
          ceiling_reasoning: parsed.ceiling_reasoning,
        },
      };

      const inserted = asRows<Record<string, unknown>>(
        await db.execute(sql`
          INSERT INTO pipzo.ai_verdicts (
            mint, trigger, model, verdict, conviction, summary, story_arc,
            bull_points, risk_flags, next_watch, snapshot_count, latest_snapshot_at,
            mcap_at_verdict, inputs_hash, prompt_tokens, completion_tokens, cost_usd, raw_json
          ) VALUES (
            ${mint}, ${"v1_" + trigger}, ${model}, ${parsed.verdict}, ${parsed.conviction},
            ${parsed.summary}, ${parsed.story_arc},
            ${JSON.stringify(parsed.bull_points)}::jsonb,
            ${JSON.stringify(parsed.risk_flags)}::jsonb,
            ${parsed.next_watch}, ${data.snaps.length}, ${null},
            ${t.mcap}, ${inputsHash}, ${pt}, ${ct}, ${costUsd}, ${JSON.stringify(rawJson)}::jsonb
          )
          RETURNING created_at, model, verdict, conviction, summary, raw_json
        `),
      );
      const thesis = extractV1ThesisFromRow(inserted[0] ?? { model, verdict: parsed.verdict, conviction: parsed.conviction, summary: parsed.summary, raw_json: rawJson });
      if (thesis) return { ok: true, thesis };
    } catch (err) {
      lastErr = err instanceof Error ? err.message.slice(0, 180) : String(err);
      await logAiUsage(db, {
        feature: PIPZO_V01_AI_FEATURE,
        model,
        mint,
        ok: false,
      }).catch(() => {});
    }
  }
  // Automatic free LLM fallback (Groq -> OpenRouter :free) if primary AI Gateway fails
  const freeRes = await callFreeLlmFallback({db,
    system: SYSTEM_PROMPT,
    prompt: lines,
    temperature: 0.25,
    maxOutputTokens: 900,
    timeoutMs: 20_000,
  });
  if (freeRes.ok) {
    try {
      const text = freeRes.text.trim().replace(/^\`\`\`json\s*/i, "").replace(/^\`\`\`\s*/i, "").replace(/\`\`\`\s*$/i, "").trim();
      const parsed = V1ThesisSchema.parse(JSON.parse(text));
      await logAiUsage(db, {
        feature: PIPZO_V01_AI_FEATURE,
        model: freeRes.model,
        mint,
        promptTokens: freeRes.promptTokens,
        completionTokens: freeRes.completionTokens,
        costUsd: 0,
        ok: true,
      });
      const rawJson = {
        ...parsed,
        v1_thesis: {
          thesis_score: parsed.thesis_score,
          ceiling_low_usd: parsed.ceiling_low_usd,
          ceiling_high_usd: parsed.ceiling_high_usd,
          ceiling_reasoning: parsed.ceiling_reasoning,
        },
      };
      const inserted = asRows<Record<string, unknown>>(
        await db.execute(sql`
          INSERT INTO pipzo.ai_verdicts (
            mint, trigger, model, verdict, conviction, summary, story_arc,
            bull_points, risk_flags, next_watch, snapshot_count, latest_snapshot_at,
            mcap_at_verdict, inputs_hash, prompt_tokens, completion_tokens, cost_usd, raw_json
          ) VALUES (
            ${mint}, ${"v1_" + trigger}, ${freeRes.model}, ${parsed.verdict}, ${parsed.conviction},
            ${parsed.summary}, ${parsed.story_arc},
            ${JSON.stringify(parsed.bull_points)}::jsonb,
            ${JSON.stringify(parsed.risk_flags)}::jsonb,
            ${parsed.next_watch}, ${data.snaps.length}, ${null},
            ${t.mcap}, ${inputsHash}, ${freeRes.promptTokens}, ${freeRes.completionTokens}, ${0}, ${JSON.stringify(rawJson)}::jsonb
          )
          RETURNING created_at, model, verdict, conviction, summary, raw_json
        `),
      );
      const thesis = extractV1ThesisFromRow(inserted[0] ?? { model: freeRes.model, verdict: parsed.verdict, conviction: parsed.conviction, summary: parsed.summary, raw_json: rawJson });
      if (thesis) return { ok: true, thesis };
    } catch (err) {
      lastErr += " | free-fallback parse: " + (err instanceof Error ? err.message.slice(0, 120) : String(err));
      await logAiUsage(db, { feature: PIPZO_V01_AI_FEATURE, model: freeRes.model, mint, ok: false }).catch(() => {});
    }
  } else {
    lastErr += " | " + freeRes.error;
  }

  return { ok: false, status: 502, error: lastErr };
}
