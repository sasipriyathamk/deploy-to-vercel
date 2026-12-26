import { loadLocks, saveSql } from "./intake.mjs";
import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { cycle } from "./engine.mjs";
import { providers } from "./providers.mjs";
export function db(signal) {
  const sql = neon(process.env.DATABASE_URL);
  return (q, args = []) => sql.query(q, args, signal ? {fetchOptions:{signal}} : {});
}
export async function logAgentAiUsage(query, entry) {
  try {
    const promptTok =
      entry.promptTokens != null && Number.isFinite(entry.promptTokens)
        ? Math.round(entry.promptTokens)
        : null;
    const compTok =
      entry.completionTokens != null && Number.isFinite(entry.completionTokens)
        ? Math.round(entry.completionTokens)
        : null;
    const cost =
      entry.costUsd != null && Number.isFinite(entry.costUsd)
        ? entry.costUsd
        : null;
    await query(
      `insert into ai_usage_log (feature, mint, provider, model, prompt_tokens, completion_tokens, cost_usd, ok)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        entry.feature || "agent_review",
        entry.mint ?? null,
        entry.provider || "vercel-ai-gateway",
        entry.model,
        promptTok,
        compTok,
        cost,
        entry.ok ?? true,
      ],
    );
  } catch (e) {
    // Best-effort durable logging; never break a cycle if ai_usage_log is unavailable.
    console.warn("[agent] ai_usage_log insert failed:", String(e?.message || e).slice(0, 140));
  }
}
export async function loadHistory(
  query,
  { type = "events", kind = "All", limit = 50, offset = 0 } = {},
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const filterKind =
    type === "exits"
      ? "Exit"
      : kind && kind !== "All"
        ? String(kind)
        : null;

  const whereClause = filterKind ? "where elem->>'kind' = $1" : "";
  const countParams = filterKind ? [filterKind] : [];
  const listParams = filterKind
    ? [filterKind, safeLimit, safeOffset]
    : [safeLimit, safeOffset];
  const limitPlaceholder = filterKind ? "$2" : "$1";
  const offsetPlaceholder = filterKind ? "$3" : "$2";

  const [countRows, itemRows] = await Promise.all([
    query(
      `select count(*)::int as total
       from keel_cycles c,
            lateral jsonb_array_elements(c.decisions) as elem
       ${whereClause}`,
      countParams,
    ),
    query(
      `select elem as decision, c.ran_at
       from keel_cycles c,
            lateral jsonb_array_elements(c.decisions) with ordinality as t(elem, ord)
       ${whereClause}
       order by c.ran_at desc, t.ord asc
       limit ${limitPlaceholder} offset ${offsetPlaceholder}`,
      listParams,
    ),
  ]);

  const total = Number(countRows?.[0]?.total || 0);
  const items = (itemRows || []).map((r) => r.decision).filter(Boolean);
  return {
    items,
    total,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + items.length < total,
  };
}
export async function run(query, simulate = null, afterCommit = null) {
  const id = randomUUID();
  const [row] = await query(
    `update keel_agent set owner=$1,lease_until=now()+interval '80 seconds',last_start=now()
 where id=1 and (lease_until is null or lease_until<now()) and (last_start is null or last_start<now()-interval '90 seconds'
 or (last_start<now()-interval '45 seconds' and
   (state->>'discovery')::bigint <= extract(epoch from now())*1000-300000)) returning state`,
    [id],
  );
  if (!row) return { skipped: true };
  const onAiUsage = (entry) => logAgentAiUsage(query, entry);
  const runner = simulate || ((s, n, intake) => cycle(s, n, intake, (warn, usage) => providers(warn, usage, query), onAiUsage));
  const { state, log, safetyReports } = await runner(row.state, Date.now(), () => loadLocks(query, id));
  const saved = await query(
    saveSql,
    [
      JSON.stringify(state),
      id,
      state.mode,
      JSON.stringify(state.issues),
      JSON.stringify(log),
    ],
  );
  if (!saved.length) throw Error("Expired lease");
  // The lease, decision journal and all Primary positions are committed before handoff.
  try {
    Promise.resolve(afterCommit?.({ id, mode: state.mode, at: state.at, log, safetyReports }))
      .catch(() => console.warn("Research scheduling failed"));
  } catch {
    console.warn("Research scheduling failed");
  }
  return { id, mode: state.mode, issues: state.issues, decisions: log.length };
}
