import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { PRO_STOP_MULTIPLE, PRO_TAKE_PROFIT_MULTIPLE } from "./paper-rules";
import { captureAt, captureConfidence, captureMc, jsonNumber, proEvidence, proEvidenceOrder, qualifyingConfidence } from "./evidence";

const BATCH_SIZE = 300;
const REFRESH_CHUNK_SIZE = 50;

async function refreshBatch(db: Pick<AppDb, "execute">, mints: string[], evidence: SQL) {
  if (!mints.length) return 0;
  const rows = await db.execute(sql`
    WITH evidence AS NOT MATERIALIZED (${evidence}), entries AS MATERIALIZED (
      SELECT DISTINCT ON (o.mint) o.mint, at, confidence, source, rank, ref, mcap, snapshot, symbol, name
      FROM evidence o ORDER BY o.mint, ${proEvidenceOrder}
    ), refreshed AS (
      SELECT w.mint, entry.at AS entry_at, entry.confidence, entry.source, entry.rank, entry.ref,
        entry.mcap AS entry_mcap, entry.snapshot, peak.at AS peak_at, peak.mc AS peak_mcap,
        latest.at AS latest_at, latest.mc AS latest_mcap,
        target.at AS target_at, target.mc AS target_mcap, stop.at AS stop_at, stop.mc AS stop_mcap,
        COALESCE(old.outcomes_checked_at, now()) AS outcomes_checked_at,
        COALESCE(t.symbol, entry.symbol, old.symbol) AS symbol,
        COALESCE(t.name, entry.name, old.name) AS name,
        (e.mint IS NOT NULL OR COALESCE(old.was_intel, false)) AS was_intel,
        (entry.source = 'capture' OR COALESCE(old.had_snapshot, false) OR EXISTS (
          SELECT 1 FROM capture_snapshots s WHERE s.mint = w.mint AND ${qualifyingConfidence(captureConfidence)} AND ${captureAt} <= now()
        )) AS had_snapshot
      FROM (SELECT unnest(ARRAY[${sql.join(mints.map((mint) => sql`${mint}::text`), sql`, `)}]) AS mint) w
      LEFT JOIN tokens t ON t.mint = w.mint
      LEFT JOIN pro_suggested_alerts old ON old.mint = w.mint
      LEFT JOIN conf80_locks c ON c.mint = w.mint
      LEFT JOIN intel_entries e ON e.mint = w.mint
      LEFT JOIN intel_live l ON l.mint = w.mint
      JOIN entries entry ON entry.mint = w.mint
      LEFT JOIN LATERAL (
        WITH later_quotes AS MATERIALIZED (
          SELECT at, mc
          FROM (
            SELECT ${captureAt} AS at, ${captureMc} AS mc
            FROM capture_snapshots s WHERE s.mint = w.mint AND s.completed_at > entry.at
            UNION ALL
            SELECT observed_at, mcap_usd FROM token_score_history
            WHERE mint = w.mint AND observed_at > entry.at
            UNION ALL
            SELECT at, mcap_usd FROM intel_events WHERE mint = w.mint AND NOT approx AND at > entry.at
            UNION ALL
            SELECT k.checked_at, COALESCE(
              ${jsonNumber(sql`k.payload->'snap'->'mcapUsd'`)},
              ${jsonNumber(sql`k.payload->'mcapUsd'`)})::float8
            FROM token_checks k WHERE k.mint = w.mint AND k.checked_at > entry.at
            UNION ALL
            SELECT q.at, q.mc FROM wallet_follow_tokens f
            CROSS JOIN LATERAL (VALUES (f.market_at, f.current_mcap_usd), (f.sv_checked_at, f.sv_mcap_usd)) q(at, mc)
            WHERE f.mint = w.mint AND q.at > entry.at
            UNION ALL
            SELECT at, mc FROM (VALUES (e.entry_at, CASE WHEN NOT e.approx THEN e.entry_mcap_usd END),
              (c.locked_at, c.entry_mcap_usd), (t.price_at, t.last_mcap_usd), (l.price_at, l.mcap_usd),
              (old.latest_at, old.latest_mcap)) AS recent(at, mc)
          ) q WHERE at > entry.at AND at <= now() AND mc > 0 AND mc < 'Infinity'::float8
        ), high_quotes AS MATERIALIZED (
          SELECT at, mc FROM later_quotes
          UNION ALL
          SELECT at, mc FROM (VALUES (t.ath_at, t.ath_mcap_usd), (c.peak_at, c.peak_mcap_usd),
            (l.peak_at, l.peak_mcap_usd), (old.peak_at, old.peak_mcap), (old.target_at, old.target_mcap)) AS highs(at, mc)
          WHERE at > entry.at AND at <= now() AND mc > 0 AND mc < 'Infinity'::float8
        )
        SELECT (SELECT to_jsonb(q) FROM later_quotes q ORDER BY at DESC, mc DESC LIMIT 1) AS latest,
          (SELECT to_jsonb(q) FROM (
            SELECT at, mc FROM high_quotes
            UNION ALL SELECT entry.at, entry.mcap WHERE entry.mcap IS NOT NULL
          ) q ORDER BY mc DESC, at LIMIT 1) AS peak,
          (SELECT to_jsonb(q) FROM high_quotes q WHERE mc >= entry.mcap * ${PRO_TAKE_PROFIT_MULTIPLE}::float8
            ORDER BY at, mc ASC LIMIT 1) AS target,
          (SELECT to_jsonb(q) FROM (
            SELECT at, mc FROM later_quotes
            UNION ALL SELECT old.stop_at, old.stop_mcap WHERE old.stop_at > entry.at
          ) q WHERE mc <= entry.mcap * ${PRO_STOP_MULTIPLE}::float8
            ORDER BY at, mc ASC LIMIT 1) AS stop
      ) quotes ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.latest) AS latest(at timestamptz, mc float8) ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.peak) AS peak(at timestamptz, mc float8) ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.target) AS target(at timestamptz, mc float8) ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.stop) AS stop(at timestamptz, mc float8) ON true
    ), saved AS (
      INSERT INTO pro_suggested_alerts AS a
        (mint, entry_at, confidence, source, rank, ref, entry_mcap, snapshot, peak_at, peak_mcap, latest_at, latest_mcap,
          target_at, target_mcap, stop_at, stop_mcap, outcomes_checked_at, symbol, name, was_intel, had_snapshot)
      SELECT * FROM refreshed
      ON CONFLICT (mint) DO UPDATE SET entry_at = EXCLUDED.entry_at, confidence = EXCLUDED.confidence,
        source = EXCLUDED.source, rank = EXCLUDED.rank, ref = EXCLUDED.ref,
        entry_mcap = EXCLUDED.entry_mcap, snapshot = EXCLUDED.snapshot, peak_at = EXCLUDED.peak_at,
        peak_mcap = EXCLUDED.peak_mcap, latest_at = EXCLUDED.latest_at, latest_mcap = EXCLUDED.latest_mcap,
        target_at = EXCLUDED.target_at, target_mcap = EXCLUDED.target_mcap, stop_at = EXCLUDED.stop_at,
        stop_mcap = EXCLUDED.stop_mcap, outcomes_checked_at = EXCLUDED.outcomes_checked_at,
        symbol = EXCLUDED.symbol, name = EXCLUDED.name, was_intel = EXCLUDED.was_intel, had_snapshot = EXCLUDED.had_snapshot
      WHERE a IS DISTINCT FROM EXCLUDED
      RETURNING 1
    )
    SELECT count(*)::int AS changed FROM saved`);
  return asRows<{ changed: number }>(rows)[0]!.changed;
}

/** Walk the entire directory, including archived tokens. Give new published signals a fast path. */
export async function sweepProAlerts(db: AppDb, limit = BATCH_SIZE) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);
    const state = asRows<{ cursor_mint: string }>(await tx.execute(sql`
      SELECT cursor_mint FROM pro_alert_sweep WHERE id = 1 FOR UPDATE SKIP LOCKED`))[0];
    if (!state) return { busy: true, scanned: 0, changed: 0 };
    const evidence = await proEvidence(tx);
    const backlog = asRows<{ mint: string }>(await tx.execute(sql`
      SELECT o.mint FROM (${evidence}) o
      LEFT JOIN pro_suggested_alerts a ON a.mint = o.mint
      WHERE a.mint IS NULL OR (o.at, o.rank, o.ref) < (a.entry_at, a.rank, a.ref)
        OR (o.at, o.rank, o.ref) = (a.entry_at, a.rank, a.ref) AND a.entry_mcap IS NULL AND o.mcap IS NOT NULL
      GROUP BY o.mint ORDER BY min(o.at), o.mint LIMIT ${limit}
    `)).map(({ mint }) => mint);
    const refreshLimit = Math.max(1, Math.floor(limit / 5), limit - backlog.length);
    const scanned = asRows<{ mint: string }>(await tx.execute(sql`
      SELECT mint FROM pro_suggested_alerts WHERE mint > ${state.cursor_mint} ORDER BY mint LIMIT ${refreshLimit}
    `)).map(({ mint }) => mint);
    const mints = [...new Set([...backlog, ...scanned])];
    // Keep the original sweep size and atomic cursor update, but cap each
    // historical refresh statement independently under the existing 15s limit.
    // A failed chunk aborts the whole transaction; no evidence is skipped.
    let changed = 0;
    for (let i = 0; i < mints.length; i += REFRESH_CHUNK_SIZE) {
      const chunk = mints.slice(i, i + REFRESH_CHUNK_SIZE);
      changed += await refreshBatch(tx, chunk, await proEvidence(tx, chunk));
    }
    await tx.execute(sql`UPDATE pro_alert_sweep SET cursor_mint = ${scanned.length < refreshLimit ? "" : scanned.at(-1)!} , last_success_at = now() WHERE id = 1`);
    return { busy: false, scanned: mints.length, discovered: backlog.length, changed };
  });
}
