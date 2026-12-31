/** Durable AI Gateway auth + usage/cost logging (ai_usage_log). Display & monitoring only. */
import { createGateway } from "ai";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";

type Db = Pick<AppDb, "execute">;

/** Vercel OIDC first (auto-injected on deployments), then KEEL_AI_API_KEY. Never use the stale AI_GATEWAY_API_KEY. */
export function aiGatewayAuthToken(env: Record<string, string | undefined> = process.env): string | null {
  return env.VERCEL_OIDC_TOKEN?.trim() || env.KEEL_AI_API_KEY?.trim() || null;
}

export function aiGatewayClient(env: Record<string, string | undefined> = process.env): ReturnType<typeof createGateway> {
  const token = aiGatewayAuthToken(env);
  return createGateway(token ? { apiKey: token } : {});
}

export type AiUsageEntry = {
  feature: string;
  mint?: string | null;
  provider?: string;
  model: string;
  promptTokens?: number | null;
  completionTokens?: number | null;
  costUsd?: number | null;
  ok?: boolean;
};

/** Best-effort durable insert into ai_usage_log. Never throws. */
export async function logAiUsage(db: Db, entry: AiUsageEntry): Promise<void> {
  try {
    const promptTok = entry.promptTokens != null && Number.isFinite(entry.promptTokens) ? Math.round(entry.promptTokens) : null;
    const compTok = entry.completionTokens != null && Number.isFinite(entry.completionTokens) ? Math.round(entry.completionTokens) : null;
    const cost = entry.costUsd != null && Number.isFinite(entry.costUsd) ? entry.costUsd : null;
    await db.execute(sql`
      INSERT INTO ai_usage_log (feature, mint, provider, model, prompt_tokens, completion_tokens, cost_usd, ok)
      VALUES (
        ${entry.feature},
        ${entry.mint ?? null},
        ${entry.provider ?? "vercel-ai-gateway"},
        ${entry.model},
        ${promptTok},
        ${compTok},
        ${cost},
        ${entry.ok ?? true}
      )
    `);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "error";
    console.warn("[keel] ai_usage_log insert failed:", msg.slice(0, 160));
  }
}

export async function countTodayFeatureCallsOrNull(db: Db, feature: string): Promise<number|null> {
  const [row] = asRows<{ n: unknown }>(await db.execute(sql`
    SELECT count(*)::int AS n
    FROM ai_usage_log
    WHERE feature = ${feature}
      AND (ok = true OR feature = 'pipzo_v01_verdict')
      AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
  `));
  return asNumber(row?.n);
}
export async function countTodayFeatureCalls(db: Db, feature: string): Promise<number> {return (await countTodayFeatureCallsOrNull(db,feature))??0;}

export type AiCostSummary = {
  todayIst: {
    calls: number;
    promptTokens: number;
    completionTokens: number;
    costUsd: number;
    byFeature: Record<string, { calls: number; costUsd: number }>;
  };
  last24h: {
    calls: number;
    costUsd: number;
  };
};

export async function loadAiCostSummary(db: Db): Promise<AiCostSummary> {
  const [byFeatRows, last24hRows] = await Promise.all([
    db.execute(sql`
      SELECT
        feature,
        count(*)::int AS calls,
        coalesce(sum(prompt_tokens), 0)::bigint AS prompt_tokens,
        coalesce(sum(completion_tokens), 0)::bigint AS completion_tokens,
        coalesce(sum(cost_usd), 0)::double precision AS cost_usd
      FROM ai_usage_log
      WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
      GROUP BY feature
    `),
    db.execute(sql`
      SELECT
        count(*)::int AS calls,
        coalesce(sum(cost_usd), 0)::double precision AS cost_usd
      FROM ai_usage_log
      WHERE created_at >= now() - interval '24 hours'
    `),
  ]);

  const byFeature: Record<string, { calls: number; costUsd: number }> = {};
  let calls = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let costUsd = 0;
  for (const r of asRows<Record<string, unknown>>(byFeatRows)) {
    const feat = String(r.feature ?? "unknown");
    const c = asNumber(r.calls) ?? 0;
    const pt = asNumber(r.prompt_tokens) ?? 0;
    const ct = asNumber(r.completion_tokens) ?? 0;
    const usd = asNumber(r.cost_usd) ?? 0;
    calls += c;
    promptTokens += pt;
    completionTokens += ct;
    costUsd += usd;
    byFeature[feat] = { calls: c, costUsd: Math.round(usd * 1e6) / 1e6 };
  }
  const r24 = asRows<Record<string, unknown>>(last24hRows)[0];
  return {
    todayIst: {
      calls,
      promptTokens,
      completionTokens,
      costUsd: Math.round(costUsd * 1e6) / 1e6,
      byFeature,
    },
    last24h: {
      calls: asNumber(r24?.calls) ?? 0,
      costUsd: Math.round((asNumber(r24?.cost_usd) ?? 0) * 1e6) / 1e6,
    },
  };
}
