/**
 * iOS/Android push via ntfy.sh. Disabled when NTFY_TOPIC is unset.
 * Fire-and-forget: a failed publish must never break ingestion or cron.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { compactUsd, signedPct } from "@/lib/format";
import { MAX_MCAP_USD, exceedsMaxMcap } from "@/lib/market-bands";

export const NTFY_SERVER = "https://ntfy.sh";
export const NTFY_TIMEOUT_MS = 3_000;
export const NTFY_FLUSH_LIMIT = 8;
const MC_WARN_USD = 60_000;
const KOL_WARN = 4;
const BUNDLER_WARN_PCT = 20;

export type NtfyKind = "sandwich" | "keel80";

export type NtfyFacts = {
  mint: string;
  symbol?: string | null;
  name?: string | null;
  confidence?: number | null;
  safety?: number | null;
  momentum?: number | null;
  flow?: number | null;
  mcapUsd?: number | null;
  liqUsd?: number | null;
  buysH1?: number | null;
  sellsH1?: number | null;
  changeH1?: number | null;
  volH1?: number | null;
  smart?: number | null;
  kol?: number | null;
  bundlerRate?: number | null;
};

function num(value: unknown): number | null {
  const n = asNumber(value);
  return n != null && Number.isFinite(n) ? n : null;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t ? t : null;
}

export function ntfyTopic(): string {
  return process.env.NTFY_TOPIC?.trim() ?? "";
}

export function ntfyEnabled(): boolean {
  return Boolean(ntfyTopic());
}

/** GMGN stores bundler as a 0–1 fraction; accept a percentage if a value is already > 1. */
export function bundlerPercent(rate: number | null | undefined): number | null {
  if (rate == null || !Number.isFinite(rate) || rate < 0) return null;
  return rate <= 1 ? rate * 100 : rate;
}

function fmtInt(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "—" : String(Math.round(value));
}

function tokenLabel(facts: NtfyFacts): string {
  const ticker = text(facts.symbol) ? `$${text(facts.symbol)}` : facts.mint.slice(0, 6);
  const name = text(facts.name);
  const symbol = text(facts.symbol);
  return name && name !== symbol ? `${ticker} (${name})` : ticker;
}

export function ntfyTitle(kind: NtfyKind, facts: NtfyFacts): string {
  const label = tokenLabel(facts);
  if (kind === "sandwich") return `🥪 SANDWICH · ${label}`;
  const conf = facts.confidence != null && Number.isFinite(facts.confidence) ? Math.round(facts.confidence) : "—";
  return `🔥 KEEL ${conf} · ${label}`;
}

export function ntfyWarning(facts: NtfyFacts): string | null {
  const bits: string[] = [];
  if (facts.mcapUsd != null && Number.isFinite(facts.mcapUsd) && facts.mcapUsd > MC_WARN_USD) bits.push("MC over $60k");
  if (facts.kol != null && Number.isFinite(facts.kol) && facts.kol >= KOL_WARN) bits.push("KOL 4+");
  const bundler = bundlerPercent(facts.bundlerRate);
  if (bundler != null && bundler > BUNDLER_WARN_PCT) bits.push(`bundler ${Math.round(bundler)}%`);
  return bits.length ? `⚠️ ${bits.join(" · ")}` : null;
}

export function ntfyBody(facts: NtfyFacts): string {
  const lines = [
    `Conf ${fmtInt(facts.confidence)} | Safety ${fmtInt(facts.safety)} · Momentum ${fmtInt(facts.momentum)} · Flow ${fmtInt(facts.flow)}`,
    `MC ${compactUsd(facts.mcapUsd)} · Liq ${compactUsd(facts.liqUsd)}`,
    `1h Buys/Sells ${fmtInt(facts.buysH1)}/${fmtInt(facts.sellsH1)} · 1h Chg ${signedPct(facts.changeH1)} · 1h Vol ${compactUsd(facts.volH1)}`,
    `Smart ${fmtInt(facts.smart)} · KOL ${fmtInt(facts.kol)}`,
  ];
  const warn = ntfyWarning(facts);
  if (warn) lines.push(warn);
  lines.push("Plan: TP +45% / SL −30%");
  return lines.join("\n");
}

export function gmgnUrl(mint: string): string {
  return `https://gmgn.ai/sol/token/${encodeURIComponent(mint)}`;
}

export function dexscreenerUrl(mint: string): string {
  return `https://dexscreener.com/solana/${encodeURIComponent(mint)}`;
}

export function ntfyPayload(kind: NtfyKind, facts: NtfyFacts, topic: string) {
  return {
    topic,
    title: ntfyTitle(kind, facts),
    message: ntfyBody(facts),
    priority: kind === "sandwich" ? 4 : 3,
    tags: kind === "sandwich" ? ["sandwich"] : ["fire"],
    click: gmgnUrl(facts.mint),
    actions: [{ action: "view", label: "DexScreener", url: dexscreenerUrl(facts.mint) }],
  };
}

/** Prefer live GMGN snapshot fields, then Keel market columns, then wallet-follow survivor stats. */
export function factsFromRow(row: Record<string, unknown>): NtfyFacts {
  const g = row.gmgn && typeof row.gmgn === "object" && !Array.isArray(row.gmgn)
    ? (row.gmgn as Record<string, unknown>)
    : {};
  return {
    mint: String(row.mint ?? ""),
    symbol: text(row.symbol) ?? text(row.wf_symbol),
    name: text(row.name) ?? text(row.wf_name),
    confidence: num(row.confidence) ?? num(row.sv_confidence),
    safety: num(g.safety) ?? num(row.sv_safety),
    momentum: num(g.momentum) ?? num(row.sv_momentum),
    flow: num(g.flow) ?? num(row.sv_flow),
    mcapUsd: num(g.mcapUsd) ?? num(row.last_mcap_usd) ?? num(row.sv_mcap_usd),
    liqUsd: num(g.liqUsd) ?? num(row.last_liq_usd) ?? num(row.sv_liq_usd),
    buysH1: num(g.buys1h) ?? num(row.last_buys_h1),
    sellsH1: num(g.sells1h) ?? num(row.last_sells_h1),
    changeH1: num(g.change1h),
    volH1: num(g.volume1h) ?? num(row.last_vol_h1),
    smart: num(g.smartDegen),
    kol: num(g.renowned),
    bundlerRate: num(g.bundlerRate),
  };
}

async function claim(db: AppDb, mint: string, kind: NtfyKind): Promise<boolean> {
  const rows = asRows<{ mint: string }>(
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind) VALUES (${mint}, ${kind})
      ON CONFLICT (mint, kind) DO NOTHING RETURNING mint`),
  );
  return rows.length > 0;
}

export async function publishNtfy(
  kind: NtfyKind,
  facts: NtfyFacts,
  options?: { fetcher?: typeof fetch; topic?: string; timeoutMs?: number },
): Promise<{ ok: boolean; status: number | null }> {
  const topic = options?.topic ?? ntfyTopic();
  if (!topic || !facts.mint) return { ok: false, status: null };
  const fetcher = options?.fetcher ?? fetch;
  try {
    const response = await fetcher(NTFY_SERVER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ntfyPayload(kind, facts, topic)),
      signal: AbortSignal.timeout(options?.timeoutMs ?? NTFY_TIMEOUT_MS),
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, status: null };
  }
}

const CANDIDATE_COLS = sql`t.mint, t.symbol, t.name, t.confidence, t.last_mcap_usd, t.last_liq_usd,
  t.last_buys_h1, t.last_sells_h1, t.last_vol_h1, t.gmgn,
  w.symbol AS wf_symbol, w.name AS wf_name, w.sv_confidence, w.sv_safety, w.sv_momentum, w.sv_flow,
  w.sv_mcap_usd, w.sv_liq_usd`;

async function sandwichCandidates(db: AppDb, limit: number): Promise<NtfyFacts[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT DISTINCT ON (w.mint) coalesce(t.mint, w.mint) AS mint,
      t.symbol, t.name, t.confidence, t.last_mcap_usd, t.last_liq_usd,
      t.last_buys_h1, t.last_sells_h1, t.last_vol_h1, t.gmgn,
      w.symbol AS wf_symbol, w.name AS wf_name, w.sv_confidence, w.sv_safety, w.sv_momentum, w.sv_flow,
      w.sv_mcap_usd, w.sv_liq_usd
    FROM wallet_follow_tokens w
    LEFT JOIN tokens t ON t.mint = w.mint
    WHERE w.keel_handoff_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM keel_notifications n WHERE n.mint = w.mint AND n.kind = 'sandwich')
    ORDER BY w.mint, w.keel_handoff_at DESC
    LIMIT ${limit}`));
  return rows.filter((r) => r.mint).map(factsFromRow).filter((f) => !exceedsMaxMcap(f.mcapUsd));
}

async function keel80Candidates(db: AppDb, limit: number): Promise<NtfyFacts[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT ${CANDIDATE_COLS}
    FROM tokens t
    LEFT JOIN LATERAL (
      SELECT symbol, name, sv_confidence, sv_safety, sv_momentum, sv_flow, sv_mcap_usd, sv_liq_usd
      FROM wallet_follow_tokens w WHERE w.mint = t.mint
      ORDER BY w.keel_handoff_at DESC NULLS LAST LIMIT 1
    ) w ON true
    WHERE t.confidence >= 80
      AND (t.last_mcap_usd IS NULL OR t.last_mcap_usd <= ${MAX_MCAP_USD})
      AND NOT EXISTS (SELECT 1 FROM keel_notifications n WHERE n.mint = t.mint AND n.kind = 'keel80')
    ORDER BY t.confidence DESC NULLS LAST
    LIMIT ${limit}`));
  return rows.filter((r) => r.mint).map(factsFromRow).filter((f) => !exceedsMaxMcap(f.mcapUsd));
}

async function deliver(
  db: AppDb,
  kind: NtfyKind,
  facts: NtfyFacts[],
  fetcher: typeof fetch,
): Promise<number> {
  let sent = 0;
  const claimed: NtfyFacts[] = [];
  for (const fact of facts) {
    try {
      if (await claim(db, fact.mint, kind)) claimed.push(fact);
    } catch (error) {
      console.warn("[keel] ntfy claim failed", error instanceof Error ? error.message : "error");
    }
  }
  if (!claimed.length) return 0;
  const results = await Promise.allSettled(claimed.map((fact) => publishNtfy(kind, fact, { fetcher })));
  for (const result of results) {
    if (result.status === "fulfilled" && result.value.ok) sent += 1;
    else if (result.status === "rejected") console.warn("[keel] ntfy publish failed");
    else if (result.status === "fulfilled" && !result.value.ok) console.warn("[keel] ntfy publish rejected", result.value.status);
  }
  return sent;
}

/** Scan for new sandwich handoffs and first conf>=80 crossings. Never throws. */
export async function flushNtfyAlerts(
  db: AppDb,
  options?: { fetcher?: typeof fetch; limit?: number },
): Promise<{ sandwich: number; keel80: number }> {
  const result = { sandwich: 0, keel80: 0 };
  if (!ntfyEnabled()) return result;
  try {
    const limit = Math.max(1, Math.min(20, options?.limit ?? NTFY_FLUSH_LIMIT));
    const fetcher = options?.fetcher ?? fetch;
    const [sandwiches, keel80] = await Promise.all([sandwichCandidates(db, limit), keel80Candidates(db, limit)]);
    result.sandwich = await deliver(db, "sandwich", sandwiches, fetcher);
    result.keel80 = await deliver(db, "keel80", keel80, fetcher);
    return result;
  } catch (error) {
    console.warn("[keel] ntfy flush", error instanceof Error ? error.message : "error");
    return result;
  }
}
