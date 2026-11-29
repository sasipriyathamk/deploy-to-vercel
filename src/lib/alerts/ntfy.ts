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

/** keel80 = legacy. conf80_lock = Conf80 lock (recorded, no longer pushed). multi_intel = the only live ntfy. */
export type NtfyKind = "sandwich" | "keel80" | "conf80_lock" | "a_plus" | "multi_intel" | "intel_lock" | "intel_update";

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
  /** Lock tags (re-lock, holders unverified, pre-migration). */
  tags?: string[];
  /** Distinct enabled tracked wallets that bought. Shown as "Keel Intel: N". */
  keelIntel?: number | null;
  /** When true, Multi Intel titles include LOCK like the lock alert. */
  locked?: boolean;
  /** Keel Intel lock entry: the conf the lock froze. */
  lockConf?: number | null;
  /** Keel Intel upgrade tier label (Good / Very Good / Strong candidate) and its wallet rule (3+ wallets). */
  tier?: string | null;
  tierRule?: string | null;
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

export function multiIntelKind(count: number): string {
  return `multi:${Math.round(count)}`;
}

export function ntfyTitle(kind: NtfyKind, facts: NtfyFacts): string {
  const label = tokenLabel(facts);
  if (kind === "sandwich") return `🥪 SANDWICH · ${label}`;
  const conf = facts.confidence != null && Number.isFinite(facts.confidence) ? Math.round(facts.confidence) : "—";
  if (kind === "multi_intel") return `🔥 KEEL · ${label}`;
  if (kind === "intel_lock") {
    const lc = facts.lockConf != null && Number.isFinite(facts.lockConf) ? Math.round(facts.lockConf) : conf;
    return `🔥 KEEL · ${label} · LOCK conf ${lc}`;
  }
  if (kind === "intel_update") return `🔥 Keel Intel updated · ${facts.tier ?? "Good"} · ${label}`;
  return `🔥 KEEL ${conf} LOCK · ${label}`;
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
  const lines: string[] = [];
  if (facts.lockConf != null && Number.isFinite(facts.lockConf)) lines.push(`LOCK conf ${fmtInt(facts.lockConf)} · MC ${compactUsd(facts.mcapUsd)}`);
  if (facts.tier) lines.push(`Keel Intel updated: ${facts.tier}${facts.tierRule ? ` (${facts.tierRule})` : ""}`);
  lines.push(
    `Conf ${fmtInt(facts.confidence)} | Safety ${fmtInt(facts.safety)} · Momentum ${fmtInt(facts.momentum)} · Flow ${fmtInt(facts.flow)}`,
    `MC ${compactUsd(facts.mcapUsd)} · Liq ${compactUsd(facts.liqUsd)}`,
    `1h Buys/Sells ${fmtInt(facts.buysH1)}/${fmtInt(facts.sellsH1)} · 1h Chg ${signedPct(facts.changeH1)} · 1h Vol ${compactUsd(facts.volH1)}`,
    `Smart ${fmtInt(facts.smart)} · KOL ${fmtInt(facts.kol)}`,
  );
  if (facts.keelIntel != null && Number.isFinite(Number(facts.keelIntel))) {
    lines.push(`Keel Intel: ${Math.max(0, Math.round(Number(facts.keelIntel)))}`);
  }
  const warn = ntfyWarning(facts);
  if (warn) lines.push(warn);
  if (facts.tags?.length) lines.push(`🏷 ${facts.tags.join(" · ")}`);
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

/** Max delivery attempts per (mint, kind); a failed push is retried on the next ticks up to this. */
export const NTFY_MAX_ATTEMPTS = 5;
/** A 'sending' row older than this is treated as crashed mid-send and may be re-claimed. */
const SENDING_LEASE = "2 minutes";

/** SQL: this (mint, kind) still needs a send (no row, or failed with attempts left, or a stale 'sending'). */
export function needsSendSql(mintCol: string, kind: string): string {
  return `NOT EXISTS (SELECT 1 FROM keel_notifications n WHERE n.mint = ${mintCol} AND n.kind = '${kind.replace(/'/g, "''")}'
    AND (n.status = 'sent' OR n.attempts >= ${NTFY_MAX_ATTEMPTS} OR (n.status = 'sending' AND n.claimed_at > now() - interval '${SENDING_LEASE}')))`;
}

/** Same lease rule, with the kind taken from the current Multi Intel wallet count. */
export function needsMultiIntelSendSql(mintCol: string, countCol: string): string {
  return `NOT EXISTS (SELECT 1 FROM keel_notifications n WHERE n.mint = ${mintCol} AND n.kind = 'multi:' || ${countCol}::text
    AND (n.status = 'sent' OR n.attempts >= ${NTFY_MAX_ATTEMPTS} OR (n.status = 'sending' AND n.claimed_at > now() - interval '${SENDING_LEASE}')))`;
}

/**
 * Lease a send. The row says 'sending' (not sent) until the push actually succeeds; two overlapping ticks can't
 * both hold the lease. Failed rows are re-leased until NTFY_MAX_ATTEMPTS.
 */
export async function leaseSend(db: AppDb, mint: string, kind: string): Promise<boolean> {
  const rows = asRows<{ mint: string }>(
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, claimed_at, notified_at)
      VALUES (${mint}, ${kind}, 'sending', 1, now(), now())
      ON CONFLICT (mint, kind) DO UPDATE SET status = 'sending', attempts = keel_notifications.attempts + 1, claimed_at = now()
      WHERE (keel_notifications.status = 'failed' AND keel_notifications.attempts < ${NTFY_MAX_ATTEMPTS})
         OR (keel_notifications.status = 'sending' AND keel_notifications.claimed_at < now() - interval '2 minutes'
             AND keel_notifications.attempts < ${NTFY_MAX_ATTEMPTS})
      RETURNING mint`),
  );
  return rows.length > 0;
}

/** Record the outcome of a leased send. notified_at/sent_at only move when the push was accepted. */
export async function settleSend(db: AppDb, mint: string, kind: string, ok: boolean, error: string | null): Promise<void> {
  await db.execute(ok
    ? sql`UPDATE keel_notifications SET status = 'sent', sent_at = now(), notified_at = now(), last_error = NULL WHERE mint = ${mint} AND kind = ${kind}`
    : sql`UPDATE keel_notifications SET status = 'failed', last_error = ${(error ?? "failed").slice(0, 200)} WHERE mint = ${mint} AND kind = ${kind}`);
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
      AND ${sql.raw(needsSendSql("w.mint", "sandwich"))}
    ORDER BY w.mint, w.keel_handoff_at DESC
    LIMIT ${limit}`));
  return rows.filter((r) => r.mint).map(factsFromRow).filter((f) => !exceedsMaxMcap(f.mcapUsd));
}

/**
 * Conf80 lock alerts: fired from the lock itself, so the alert uses exactly the lock gate
 * (confidence > 80, every veto, the $11K minimum, holder-data hold). Locks from the last 6h only.
 */
async function lockCandidates(db: AppDb, limit: number): Promise<NtfyFacts[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT ${CANDIDATE_COLS}, c.entry_confidence, c.entry_mcap_usd, c.relock, c.holders_unverified, c.pre_graduation
    FROM conf80_locks c
    JOIN tokens t ON t.mint = c.mint
    LEFT JOIN LATERAL (
      SELECT symbol, name, sv_confidence, sv_safety, sv_momentum, sv_flow, sv_mcap_usd, sv_liq_usd
      FROM wallet_follow_tokens w WHERE w.mint = t.mint
      ORDER BY w.keel_handoff_at DESC NULLS LAST LIMIT 1
    ) w ON true
    WHERE c.locked_at > now() - interval '6 hours'
      AND ${sql.raw(needsSendSql("c.mint", "conf80_lock"))}
    ORDER BY c.locked_at
    LIMIT ${limit}`));
  return rows.filter((r) => r.mint).map((r) => {
    const f = factsFromRow(r);
    const tags = [r.relock ? "re-lock" : null, r.holders_unverified ? "holders unverified" : null, r.pre_graduation ? "pre-migration" : null].filter(Boolean);
    return { ...f, confidence: num(r.entry_confidence) ?? f.confidence, mcapUsd: num(r.entry_mcap_usd) ?? f.mcapUsd, tags: tags as string[] };
  });
}

async function deliver(
  db: AppDb,
  kind: NtfyKind,
  facts: NtfyFacts[],
  fetcher: typeof fetch,
): Promise<number> {
  let sent = 0;
  for (const fact of facts) {
    let leased = false;
    try {
      leased = await leaseSend(db, fact.mint, kind);
    } catch (error) {
      console.warn("[keel] ntfy lease failed", error instanceof Error ? error.message : "error");
    }
    if (!leased) continue;
    const result = await publishNtfy(kind, fact, { fetcher });
    if (!result.ok) console.warn("[keel] ntfy publish failed", result.status);
    await settleSend(db, fact.mint, kind, result.ok, result.ok ? null : `HTTP ${result.status ?? "error"}`);
    if (result.ok) sent += 1;
  }
  return sent;
}

/** Lock and sandwich ntfy are recorded but not pushed. Multi Intel is the only live topic. */
export async function flushNtfyAlerts(
  _db?: AppDb,
  _options?: { fetcher?: typeof fetch; limit?: number },
): Promise<{ sandwich: number; keel80: number }> {
  return { sandwich: 0, keel80: 0 };
}
