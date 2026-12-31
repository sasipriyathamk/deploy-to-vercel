/**
 * Keel Intel alerts. The ONLY ntfy pushes Keel sends, with one hard rule: a token is announced ONCE (its entry,
 * whichever path made it: 2+ wallet buys or a high-conf lock), then at most one "Keel Intel updated" per tier
 * (2+ wallets Good, 3+ Very Good, 4+ Strong candidate), upward only, never for a tier already reached at entry.
 *
 * Dedupe is in the database: intel_alerts has PRIMARY KEY (mint, tier). Tier 0 is the entry. A send is a lease on
 * that row (INSERT ... ON CONFLICT), so two overlapping ticks can never both send, and a sent/covered row is final.
 * Legacy keel_notifications multi:N rows count as an alerted entry and as reached tiers, so an old deploy that is
 * still running during a release cannot cause a repeat.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { exceedsMaxMcap } from "@/lib/market-bands";
import { NTFY_MAX_ATTEMPTS, factsFromRow, ntfyEnabled, publishNtfy, type NtfyFacts } from "@/lib/alerts/ntfy";
import { INTEL_FROZEN_CONF_OK, INTEL_MAX_MCAP_USD, isLogOnly } from "./gate";
import { INTEL_TIERS, TIER_LABEL, TIER_RULE, tierOf, type IntelTier } from "./tier";

type AlertRow = { mint: string; tier: number; status: string; attempts: number; fresh: boolean };

/** A tier row that blocks another send: sent, covered, out of attempts, or being sent right now. */
const settled = (r: AlertRow) => r.status === "sent" || r.status === "covered" || r.attempts >= NTFY_MAX_ATTEMPTS || (r.status === "sending" && r.fresh);

/** Lease one (mint, tier). True only for the single caller that may send. Failed rows are re-leased up to NTFY_MAX_ATTEMPTS. */
export async function leaseIntelAlert(db: AppDb, mint: string, tier: 0 | IntelTier, kind: "entry" | "upgrade", wallets: number, source: string): Promise<boolean> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    INSERT INTO intel_alerts (mint, tier, kind, status, attempts, wallets, source, claimed_at)
    VALUES (${mint}, ${tier}, ${kind}, 'sending', 1, ${wallets}, ${source}, now())
    ON CONFLICT (mint, tier) DO UPDATE SET status = 'sending', attempts = intel_alerts.attempts + 1, claimed_at = now(), wallets = EXCLUDED.wallets
    WHERE (intel_alerts.status = 'failed' AND intel_alerts.attempts < ${NTFY_MAX_ATTEMPTS})
       OR (intel_alerts.status = 'sending' AND intel_alerts.claimed_at < now() - interval '2 minutes' AND intel_alerts.attempts < ${NTFY_MAX_ATTEMPTS})
    RETURNING mint`));
  return rows.length > 0;
}

async function settleIntelAlert(db: AppDb, mint: string, tier: number, ok: boolean, error: string | null): Promise<void> {
  await db.execute(ok
    ? sql`UPDATE intel_alerts SET status = 'sent', sent_at = now(), last_error = NULL WHERE mint = ${mint} AND tier = ${tier}`
    : sql`UPDATE intel_alerts SET status = 'failed', last_error = ${(error ?? "failed").slice(0, 200)} WHERE mint = ${mint} AND tier = ${tier}`);
}

/** Mark tiers as reached-without-alert. Never overwrites an existing row. */
async function coverTiers(db: AppDb, mint: string, tiers: readonly number[], wallets: number, source: string, note: string): Promise<void> {
  for (const t of tiers) {
    await db.execute(sql`INSERT INTO intel_alerts (mint, tier, kind, status, wallets, source, last_error)
      VALUES (${mint}, ${t}, 'upgrade', 'covered', ${wallets}, ${source}, ${note}) ON CONFLICT (mint, tier) DO NOTHING`);
  }
}

const SELECT_COLS = sql`t.symbol, t.name, t.confidence, t.last_mcap_usd, t.last_liq_usd,
  t.last_buys_h1, t.last_sells_h1, t.last_vol_h1, t.gmgn,
  w.symbol AS wf_symbol, w.name AS wf_name, w.sv_confidence, w.sv_safety, w.sv_momentum, w.sv_flow, w.sv_mcap_usd, w.sv_liq_usd`;
const WF_JOIN = sql`LEFT JOIN LATERAL (
    SELECT symbol, name, sv_confidence, sv_safety, sv_momentum, sv_flow, sv_mcap_usd, sv_liq_usd
    FROM wallet_follow_tokens wf WHERE wf.mint = t.mint ORDER BY wf.keel_handoff_at DESC NULLS LAST LIMIT 1
  ) w ON true`;
/** Highest wallet count ever alerted by the old multi:N scheme. */
const LEGACY_N = sql`COALESCE((SELECT max(substring(k.kind from 7)::int) FROM keel_notifications k
    WHERE k.mint = e.mint AND k.kind ~ '^multi:[0-9]+$' AND k.status = 'sent'), 0)`;

export type IntelAlertResult = { claimed: number; sent: number; skipped: number; upgrades: number;partial?:boolean };

/**
 * Entry alerts: every Keel Intel entry that has not been announced. Then upgrade alerts. Never throws.
 * The entry itself is created elsewhere (captureIntelEntries for 2+ wallets, captureLockEntries for locks).
 */
export async function flushIntelAlerts(db: AppDb, options?: { fetcher?: typeof fetch; limit?: number;deadline?:number }): Promise<IntelAlertResult> {
  const out: IntelAlertResult = { claimed: 0, sent: 0, skipped: 0, upgrades: 0 };
  try {
    if (!ntfyEnabled()) return out;
    const limit = Math.max(1, Math.min(20, options?.limit ?? 10));
    const fetcher = options?.fetcher ?? fetch;
    let attempts = 0;
    const expired=()=>options?.deadline!=null&&Date.now()+4_000>=options.deadline;
    if(expired())return {...out,partial:true};

    // ---- 1. entry alerts: exactly one per token, ever ----
    const due = asRows<Record<string, unknown>>(await db.execute(sql`
      SELECT e.mint, e.entry_count, e.entry_source, e.entry_mcap_usd, (e.snapshot->>'conf')::float8 AS entry_conf,
        COALESCE(m.wallet_count, 0) AS wallet_count, (c.mint IS NOT NULL) AS lock_mint, ${SELECT_COLS}
      FROM intel_entries e
      JOIN tokens t ON t.mint = e.mint
      LEFT JOIN multi_intel m ON m.mint = e.mint
      LEFT JOIN conf80_locks c ON c.mint = e.mint
      ${WF_JOIN}
      WHERE e.excluded_at IS NULL AND ${INTEL_FROZEN_CONF_OK}
        AND NOT EXISTS (SELECT 1 FROM intel_alerts a WHERE a.mint = e.mint AND a.tier = 0
          AND (a.status IN ('sent', 'covered') OR a.attempts >= ${NTFY_MAX_ATTEMPTS}
            OR (a.status = 'sending' AND a.claimed_at > now() - interval '2 minutes')))
        AND ${LEGACY_N} = 0
      ORDER BY e.entry_at
      LIMIT 60`));
    for (const row of due) {
      if(expired())return {...out,partial:true};
      const mint = String(row.mint);
      const source = row.entry_source === "lock" ? "lock" : "multi";
      const wallets = Math.max(asNumber(row.wallet_count) ?? 0, source === "multi" ? asNumber(row.entry_count) ?? 0 : 0);
      // CRY-53: entry MC above $600K is log only. Settle the entry row as covered (never sent, never retried) and move on.
      if (isLogOnly(asNumber(row.entry_mcap_usd))) {
        if (await leaseIntelAlert(db, mint, 0, "entry", wallets, source).catch(() => false)) {
          await db.execute(sql`UPDATE intel_alerts SET status = 'covered', last_error = 'log_only_above_600k' WHERE mint = ${mint} AND tier = 0`);
          await coverTiers(db, mint, INTEL_TIERS, wallets, source, "log_only_above_600k");
          out.skipped += 1;
        }
        continue;
      }
      if (attempts >= limit) break;
      attempts += 1;
      const base = factsFromRow(row);
      const facts: NtfyFacts = source === "lock"
        ? { ...base, confidence: asNumber(row.entry_conf) ?? base.confidence, keelIntel: wallets, lockConf: asNumber(row.entry_conf) ?? base.confidence }
        : { ...base, keelIntel: wallets, locked: Boolean(row.lock_mint) };
      const covered = INTEL_TIERS.filter((t) => t <= tierOf(wallets));
      if (exceedsMaxMcap(facts.mcapUsd)) {
        if (await leaseIntelAlert(db, mint, 0, "entry", wallets, source).catch(() => false)) {
          await db.execute(sql`UPDATE intel_alerts SET status = 'sent', sent_at = now(), last_error = 'over_max_mcap' WHERE mint = ${mint} AND tier = 0`);
          await coverTiers(db, mint, covered, wallets, source, "at entry");
          out.skipped += 1;
        }
        continue;
      }
      let leased = false;
      try {
        leased = await leaseIntelAlert(db, mint, 0, "entry", wallets, source);
      } catch (error) {
        console.warn("[keel] intel alert lease failed", error instanceof Error ? error.message : "error");
      }
      if (!leased) continue;
      out.claimed += 1;
      await coverTiers(db, mint, covered, wallets, source, "reached at entry");
      const result = await publishNtfy(source === "lock" ? "intel_lock" : "multi_intel", facts, { fetcher });
      if (!result.ok) console.warn("[keel] intel ntfy failed", result.status);
      await settleIntelAlert(db, mint, 0, result.ok, result.ok ? null : `HTTP ${result.status ?? "error"}`);
      if (result.ok) {
        out.sent += 1;
        await db.execute(sql`UPDATE multi_intel SET notified_count = GREATEST(notified_count, ${wallets}), notified_at = now() WHERE mint = ${mint}`);
      }
    }

    // ---- 2. upgrade alerts: entered tokens that gained wallets, one per tier, upward only ----
    if(expired())return {...out,partial:true};
    const ups = asRows<Record<string, unknown>>(await db.execute(sql`
      SELECT e.mint, e.entry_count, e.entry_source, m.wallet_count, ${LEGACY_N} AS legacy_n, ${SELECT_COLS}
      FROM intel_entries e
      JOIN multi_intel m ON m.mint = e.mint AND m.wallet_count >= 2
      JOIN tokens t ON t.mint = e.mint
      ${WF_JOIN}
      WHERE e.excluded_at IS NULL AND ${INTEL_FROZEN_CONF_OK}
        AND NOT COALESCE(e.entry_mcap_usd > ${INTEL_MAX_MCAP_USD}, false)
        AND (EXISTS (SELECT 1 FROM intel_alerts a WHERE a.mint = e.mint AND a.tier = 0 AND a.status = 'sent') OR ${LEGACY_N} > 0)
      ORDER BY m.updated_at DESC
      LIMIT 80`));
    if (ups.length > 0) {
      const mints = ups.map((r) => String(r.mint));
      const existing = asRows<Record<string, unknown>>(await db.execute(sql`
        SELECT mint, tier, status, attempts, (claimed_at > now() - interval '2 minutes') AS fresh
        FROM intel_alerts WHERE tier > 0 AND mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})`));
      const byMint = new Map<string, AlertRow[]>();
      for (const r of existing) {
        const list = byMint.get(String(r.mint)) ?? [];
        list.push({ mint: String(r.mint), tier: asNumber(r.tier) ?? 0, status: String(r.status), attempts: asNumber(r.attempts) ?? 0, fresh: Boolean(r.fresh) });
        byMint.set(String(r.mint), list);
      }
      for (const row of ups) {
        if(expired())return {...out,partial:true};
        if (attempts >= limit) break;
        const mint = String(row.mint);
        const wallets = asNumber(row.wallet_count) ?? 0;
        const floor = Math.max(tierOf(asNumber(row.entry_count)), tierOf(asNumber(row.legacy_n)));
        const rows = byMint.get(mint) ?? [];
        const open = INTEL_TIERS.filter((t) => t > floor && t <= tierOf(wallets) && !rows.some((r) => r.tier === t && settled(r)));
        if (open.length === 0) continue;
        attempts += 1;
        const top = open[open.length - 1]!;
        const facts: NtfyFacts = { ...factsFromRow(row), keelIntel: wallets, tier: TIER_LABEL[top], tierRule: TIER_RULE[top] };
        if (exceedsMaxMcap(facts.mcapUsd)) {
          await coverTiers(db, mint, open, wallets, "multi", "over_max_mcap");
          out.skipped += 1;
          continue;
        }
        let leased = false;
        try {
          leased = await leaseIntelAlert(db, mint, top, "upgrade", wallets, row.entry_source === "lock" ? "lock" : "multi");
        } catch (error) {
          console.warn("[keel] intel upgrade lease failed", error instanceof Error ? error.message : "error");
        }
        if (!leased) continue;
        out.claimed += 1;
        // A jump past several tiers sends ONE alert, at the top tier. The lower ones are covered, never sent.
        await coverTiers(db, mint, open.filter((t) => t < top), wallets, "multi", `jumped to ${top}`);
        const result = await publishNtfy("intel_update", facts, { fetcher });
        if (!result.ok) console.warn("[keel] intel upgrade ntfy failed", result.status);
        await settleIntelAlert(db, mint, top, result.ok, result.ok ? null : `HTTP ${result.status ?? "error"}`);
        if (result.ok) {
          out.sent += 1;
          out.upgrades += 1;
          await db.execute(sql`UPDATE multi_intel SET notified_count = GREATEST(notified_count, ${wallets}), notified_at = now() WHERE mint = ${mint}`);
        }
      }
    }
    return out;
  } catch (error) {
    console.warn("[keel] intel alerts", error instanceof Error ? error.message.slice(0, 120) : "error");
    return out;
  }
}
