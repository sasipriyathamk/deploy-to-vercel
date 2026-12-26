import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { cycle } from "./engine.mjs";
import { providers } from "./providers.mjs";
export function db() {
  const sql = neon(process.env.DATABASE_URL);
  return (q, args = []) => sql.query(q, args);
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
export async function run(query, simulate = null) {
  const id = randomUUID();
  const [row] = await query(
    `update keel_agent set owner=$1,lease_until=now()+interval '80 seconds',last_start=now()
 where id=1 and (lease_until is null or lease_until<now()) and (last_start is null or last_start<now()-interval '90 seconds') returning state`,
    [id],
  );
  if (!row) return { skipped: true };
  const wallets = await query(
    "select address from pipzo.selected_wallets where enabled order by added_at limit 2",
  ).catch(() => null);
  const onAiUsage = (entry) => logAgentAiUsage(query, entry);
  const runner =
    simulate || ((s, n, w) => cycle(s, n, w, providers, onAiUsage));
  const { state, log } = await runner(
    row.state,
    Date.now(),
    wallets?.map((x) => x.address) || [],
  );
  if (!wallets) state.issues.push("Wallet configuration unavailable");
  const saved = await query(
    `with saved as (update keel_agent set state=$1::jsonb,owner=null,lease_until=null where owner=$2 and lease_until>now() returning $2::uuid as owner)
 insert into keel_cycles(id,mode,issues,decisions) select owner,$3,$4::jsonb,$5::jsonb from saved returning id`,
    [
      JSON.stringify(state),
      id,
      state.mode,
      JSON.stringify(state.issues),
      JSON.stringify(log),
    ],
  );
  if (!saved.length) throw Error("Expired lease");
  return { id, mode: state.mode, issues: state.issues, decisions: log.length };
}
