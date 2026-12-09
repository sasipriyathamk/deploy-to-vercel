import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { PRO_STOP_MULTIPLE, PRO_TAKE_PROFIT_MULTIPLE } from "./paper-rules";
import { tokenMetrics } from "./readings";

const BATCH_SIZE = 300;
const jsonNumber = (v: SQL) => sql`CASE WHEN jsonb_typeof(${v}) = 'number' THEN (${v})::numeric END`;
const captureAt = sql`s.completed_at`;
const captureMc = sql`COALESCE(${jsonNumber(sql`s.fields->'mcap_usd'->'v'`)},
  ${jsonNumber(sql`s.keel_state->'mcap_usd'`)})::float8`;

async function refreshBatch(db: Pick<AppDb, "execute">, mints: string[]) {
  if (!mints.length) return 0;
  const rows = await db.execute(sql`
    WITH refreshed AS (
      SELECT t.mint, entry.*, peak.at AS peak_at, peak.mc AS peak_mcap,
        latest.at AS latest_at, latest.mc AS latest_mcap,
        target.at AS target_at, target.mc AS target_mcap, stop.at AS stop_at, stop.mc AS stop_mcap,
        COALESCE(old.outcomes_checked_at, now()) AS outcomes_checked_at
      FROM tokens t
      LEFT JOIN pro_suggested_alerts old ON old.mint = t.mint
      LEFT JOIN conf80_locks c ON c.mint = t.mint
      LEFT JOIN intel_entries e ON e.mint = t.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      CROSS JOIN LATERAL (
        SELECT at AS entry_at, conf::int AS confidence, source, rank, ref,
          CASE WHEN mc > 0 AND mc < 'Infinity'::float8 THEN mc END AS entry_mcap, snapshot
        FROM (
          SELECT ${captureAt} AS at, ${jsonNumber(sql`s.keel_state->'confidence'`)} AS conf,
            'capture' AS source, 0 AS rank, s.id AS ref, ${captureMc} AS mc,
            jsonb_build_object('kind', s.kind, 'fields', s.fields, 'keel_state', s.keel_state) AS snapshot, false AS retained
          FROM capture_snapshots s WHERE s.mint = t.mint AND s.completed_at IS NOT NULL
          UNION ALL
          SELECT h.observed_at, h.confidence, 'score_history', 1, h.id, h.mcap_usd,
            jsonb_build_object('safety', h.safety, 'momentum', h.momentum, 'flow', h.flow,
              'liq', h.liq_usd, 'holders', h.holder_count, 'bundler', h.bundler_rate * 100,
              'top10', h.top10_rate * 100, 'insiders', h.insider_rate * 100, 'dev', h.dev_hold_rate * 100,
              'kol', h.renowned_count, 'smart', h.smart_degen_count, 'chgH1', h.change_1h, 'volMc', h.vol_mcap), false
          FROM token_score_history h WHERE h.mint = t.mint AND h.confidence > 90
          UNION ALL
          SELECT c.locked_at, c.entry_confidence, 'lock', 2, 0, c.entry_mcap_usd,
            jsonb_build_object('safety', c.entry_safety, 'momentum', c.entry_momentum, 'flow', c.entry_flow,
              'liq', c.entry_liq_usd), false
          UNION ALL
          SELECT e.entry_at, ${jsonNumber(sql`e.snapshot->'conf'`)}, 'intel', 3, 0,
            CASE WHEN NOT e.approx THEN e.entry_mcap_usd END, e.snapshot, false
          UNION ALL
          SELECT r.at, r.confidence, 'published', 4, 0, r.mcap, r.snapshot, false
          FROM pro_confidence_readings r WHERE r.mint = t.mint
          UNION ALL
          SELECT r.ready_at, r.ready_confidence, 'lock_ready', 5, 0, r.ready_mcap_usd, '{}'::jsonb, false
          FROM conf80_ready r WHERE r.mint = t.mint AND r.ready_confidence > 90
          UNION ALL
          SELECT w.read_at, w.conf, w.source, w.rank, 0, w.mc, w.snapshot, false
          FROM wallet_follow_tokens f
          CROSS JOIN LATERAL (VALUES
            (f.market_at, f.confidence, 'wallet_follow', 7, f.current_mcap_usd,
              jsonb_build_object('safety', f.safety, 'momentum', f.momentum, 'flow', f.flow, 'liq', f.liq_usd, 'holders', f.holders)),
            (f.sv_checked_at, f.sv_confidence, 'wallet_survivor', 8, f.sv_mcap_usd,
              jsonb_build_object('safety', f.sv_safety, 'momentum', f.sv_momentum, 'flow', f.sv_flow, 'liq', f.liq_usd, 'holders', f.holders))
          ) w(read_at, conf, source, rank, mc, snapshot)
          WHERE f.mint = t.mint AND (f.confidence > 90 OR f.sv_confidence > 90)
          UNION ALL
          SELECT t.last_checked_at, t.confidence, 'token', 9, 0, t.last_mcap_usd, ${tokenMetrics}, false
          UNION ALL
          SELECT old.entry_at, old.confidence, old.source, old.rank, old.ref, old.entry_mcap, old.snapshot, true
        ) candidates
        WHERE conf BETWEEN 91 AND 100 AND at <= now()
        ORDER BY at, rank, ref, (mc > 0 AND mc < 'Infinity'::float8) DESC NULLS LAST, retained DESC, mc DESC NULLS LAST
        LIMIT 1
      ) entry
      LEFT JOIN LATERAL (
        WITH later_quotes AS MATERIALIZED (
          SELECT at, mc
          FROM (
            SELECT ${captureAt} AS at, ${captureMc} AS mc
            FROM capture_snapshots s WHERE s.mint = t.mint AND s.completed_at > entry.entry_at
            UNION ALL
            SELECT observed_at, mcap_usd FROM token_score_history
            WHERE mint = t.mint AND observed_at > entry.entry_at
            UNION ALL
            SELECT at, mcap_usd FROM intel_events WHERE mint = t.mint AND NOT approx AND at > entry.entry_at
            UNION ALL
            SELECT k.checked_at, COALESCE(
              ${jsonNumber(sql`k.payload->'snap'->'mcapUsd'`)},
              ${jsonNumber(sql`k.payload->'mcapUsd'`)})::float8
            FROM token_checks k WHERE k.mint = t.mint AND k.checked_at > entry.entry_at
            UNION ALL
            SELECT at, mc FROM (VALUES (t.price_at, t.last_mcap_usd), (l.price_at, l.mcap_usd),
              (old.latest_at, old.latest_mcap)) AS recent(at, mc)
          ) q WHERE at > entry.entry_at AND at <= now() AND mc > 0 AND mc < 'Infinity'::float8
        ), high_quotes AS MATERIALIZED (
          SELECT at, mc FROM later_quotes
          UNION ALL
          SELECT at, mc FROM (VALUES (t.ath_at, t.ath_mcap_usd), (c.peak_at, c.peak_mcap_usd),
            (l.peak_at, l.peak_mcap_usd), (old.peak_at, old.peak_mcap), (old.target_at, old.target_mcap)) AS highs(at, mc)
          WHERE at > entry.entry_at AND at <= now() AND mc > 0 AND mc < 'Infinity'::float8
        )
        SELECT (SELECT to_jsonb(q) FROM later_quotes q ORDER BY at DESC, mc DESC LIMIT 1) AS latest,
          (SELECT to_jsonb(q) FROM (
            SELECT at, mc FROM high_quotes
            UNION ALL SELECT entry.entry_at, entry.entry_mcap WHERE entry.entry_mcap IS NOT NULL
          ) q ORDER BY mc DESC, at LIMIT 1) AS peak,
          (SELECT to_jsonb(q) FROM high_quotes q WHERE mc >= entry.entry_mcap * ${PRO_TAKE_PROFIT_MULTIPLE}::float8
            ORDER BY at, mc ASC LIMIT 1) AS target,
          (SELECT to_jsonb(q) FROM (
            SELECT at, mc FROM later_quotes
            UNION ALL SELECT old.stop_at, old.stop_mcap WHERE old.stop_at > entry.entry_at
          ) q WHERE mc <= entry.entry_mcap * ${PRO_STOP_MULTIPLE}::float8
            ORDER BY at, mc ASC LIMIT 1) AS stop
      ) quotes ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.latest) AS latest(at timestamptz, mc float8) ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.peak) AS peak(at timestamptz, mc float8) ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.target) AS target(at timestamptz, mc float8) ON true
      LEFT JOIN LATERAL jsonb_to_record(quotes.stop) AS stop(at timestamptz, mc float8) ON true
      WHERE t.mint IN (${sql.join(mints.map((mint) => sql`${mint}`), sql`, `)})
    ), saved AS (
      INSERT INTO pro_suggested_alerts AS a
        (mint, entry_at, confidence, source, rank, ref, entry_mcap, snapshot, peak_at, peak_mcap, latest_at, latest_mcap,
          target_at, target_mcap, stop_at, stop_mcap, outcomes_checked_at)
      SELECT * FROM refreshed
      ON CONFLICT (mint) DO UPDATE SET entry_at = EXCLUDED.entry_at, confidence = EXCLUDED.confidence,
        source = EXCLUDED.source, rank = EXCLUDED.rank, ref = EXCLUDED.ref,
        entry_mcap = EXCLUDED.entry_mcap, snapshot = EXCLUDED.snapshot, peak_at = EXCLUDED.peak_at,
        peak_mcap = EXCLUDED.peak_mcap, latest_at = EXCLUDED.latest_at, latest_mcap = EXCLUDED.latest_mcap,
        target_at = EXCLUDED.target_at, target_mcap = EXCLUDED.target_mcap, stop_at = EXCLUDED.stop_at,
        stop_mcap = EXCLUDED.stop_mcap, outcomes_checked_at = EXCLUDED.outcomes_checked_at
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
    const batch = await tx.execute(sql`SELECT mint FROM tokens WHERE mint > ${state.cursor_mint} ORDER BY mint LIMIT ${limit}`);
    const newReadings = await tx.execute(sql`SELECT r.mint FROM pro_confidence_readings r WHERE NOT EXISTS (
        SELECT 1 FROM pro_suggested_alerts a WHERE a.mint = r.mint
      ) ORDER BY r.at DESC, r.mint LIMIT 60`);
    const scanned = asRows<{ mint: string }>(batch).map(({ mint }) => mint);
    const mints = [...new Set([...scanned, ...asRows<{ mint: string }>(newReadings).map(({ mint }) => mint)])];
    const changed = await refreshBatch(tx, mints);
    await tx.execute(sql`UPDATE pro_alert_sweep SET cursor_mint = ${scanned.length < limit ? "" : scanned.at(-1)!} WHERE id = 1`);
    return { busy: false, scanned: mints.length, changed };
  });
}
