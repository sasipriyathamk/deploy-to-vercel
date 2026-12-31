import { atLockGMGN } from "@/lib/conf80/integrity";
import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { PRO_MIN_CONFIDENCE, tokenMetrics } from "./readings";

export const jsonNumber = (v: SQL) => sql`CASE WHEN trim(both '"' from (${v})::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (${v})::text)::numeric END`;
export const captureAt = sql`COALESCE(s.completed_at, s.created_at)`;
export const captureMc = sql`COALESCE(${jsonNumber(sql`s.fields->'mcap_usd'->'v'`)},
  ${jsonNumber(sql`s.keel_state->'mcap_usd'`)})::float8`;
export const captureConfidence = sql`COALESCE(${jsonNumber(sql`s.keel_state->'confidence'`)},
  ${jsonNumber(sql`s.decision->'confidence'`)}, ${jsonNumber(sql`s.fields->'confidence'->'v'`)})`;
// Literals allow PostgreSQL to prove the partial-index predicate even for a generic plan.
const proFloor = sql.raw(String(PRO_MIN_CONFIDENCE));
export const qualifyingConfidence = (confidence: SQL) => sql`${confidence} BETWEEN ${proFloor} AND 100
  AND trunc(${confidence}) = ${confidence}`;
const checkConfidence = sql`COALESCE(${jsonNumber(sql`k.payload->'confidence'`)}, ${jsonNumber(sql`k.payload->'token'->'confidence'`)},
  ${jsonNumber(sql`k.payload->'snap'->'confidence'`)})`;
const telegramCatalog = sql`SELECT to_regclass('telegram_alerts') IS NOT NULL AS alerts,
  to_regclass('alert_observations') IS NOT NULL AS observations`;

export async function proEvidence(db: Pick<AppDb, "execute">, mints?: readonly string[]) {
  // Scope every UNION arm before evaluating JSON confidence or building snapshots.
  // Omitted mints preserve the complete discovery evidence universe.
  const scope = (alias: string) => mints === undefined ? sql`` : mints.length
    ? sql` AND ${sql.raw(alias + ".mint")} = ANY(ARRAY[${sql.join(mints.map(mint => sql`${mint}::text`), sql`, `)}])`
    : sql` AND false`;

  const optional = asRows<{ alerts: boolean; observations: boolean }>(await db.execute(telegramCatalog))[0];
  const telegram = optional?.alerts ? sql`
    UNION ALL
    SELECT a.mint, a.snapshot_at, a.confidence, 'telegram', 11, a.id,
      COALESCE(${jsonNumber(sql`a.snapshot->'market'->'mcapUsd'`)}, ${jsonNumber(sql`a.snapshot->'mcapUsd'`)}, CASE WHEN a.basis = 'mcap' THEN a.entry_value END),
      '{}'::jsonb, NULL, NULL, false FROM telegram_alerts a WHERE a.confidence >= ${PRO_MIN_CONFIDENCE} ${scope("a")}
    ${optional.observations ? sql`
      UNION ALL
      SELECT a.mint, o.observed_at, COALESCE(${jsonNumber(sql`o.snapshot->'token'->'confidence'`)}, ${jsonNumber(sql`o.snapshot->'confidence'`)}),
        'telegram_observation', 12, o.id, o.mcap_usd, '{}'::jsonb, NULL, NULL, false
      FROM alert_observations o JOIN telegram_alerts a ON a.id = o.alert_id WHERE true ${scope("a")}
    ` : sql``}` : sql``;

  return sql`
    SELECT mint, at, conf::int AS confidence, source, rank, ref,
      CASE WHEN mc > 0 AND mc < 'Infinity'::float8 THEN mc END AS mcap,
      snapshot, symbol, name, retained
    FROM (
      SELECT s.mint, ${captureAt} AS at, ${captureConfidence} AS conf,
        'capture' AS source, 0 AS rank, s.id AS ref, ${captureMc} AS mc,
        jsonb_build_object('kind', s.kind, 'fields', s.fields, 'keel_state', s.keel_state) AS snapshot,
        NULL::text AS symbol, NULL::text AS name, false AS retained
      FROM capture_snapshots s WHERE ${qualifyingConfidence(captureConfidence)} ${scope("s")}
      UNION ALL
      SELECT h.mint, h.observed_at, h.confidence, 'score_history', 1, h.id, h.mcap_usd,
        jsonb_build_object('safety', h.safety, 'momentum', h.momentum, 'flow', h.flow,
          'liq', h.liq_usd, 'holders', h.holder_count, 'bundler', h.bundler_rate * 100,
          'top10', h.top10_rate * 100, 'insiders', h.insider_rate * 100, 'dev', h.dev_hold_rate * 100,
          'kol', h.renowned_count, 'smart', h.smart_degen_count, 'chgH1', h.change_1h, 'volMc', h.vol_mcap),
        NULL, NULL, false
      FROM token_score_history h WHERE h.confidence BETWEEN ${PRO_MIN_CONFIDENCE} AND 100 ${scope("h")}
      UNION ALL
      SELECT c.mint, c.locked_at, c.entry_confidence, 'lock', 2, 0, c.entry_mcap_usd,
        jsonb_build_object('safety', CASE WHEN ${sql.raw(atLockGMGN)} THEN c.entry_safety END, 'momentum', CASE WHEN ${sql.raw(atLockGMGN)} THEN c.entry_momentum END, 'flow', CASE WHEN ${sql.raw(atLockGMGN)} THEN c.entry_flow END,
          'liq', c.entry_liq_usd), c.symbol, NULL, false FROM conf80_locks c WHERE true ${scope("c")}
      UNION ALL
      SELECT e.mint, e.entry_at, COALESCE(${jsonNumber(sql`e.snapshot->'conf'`)}, ${jsonNumber(sql`e.snapshot->'confidence'`)}),
        'intel', 3, 0, CASE WHEN NOT e.approx THEN e.entry_mcap_usd END, e.snapshot, NULL, NULL, false
      FROM intel_entries e WHERE true ${scope("e")}
      UNION ALL
      SELECT r.mint, r.at, r.confidence, 'published', 4, 0, r.mcap, r.snapshot, NULL, NULL, false
      FROM pro_confidence_readings r WHERE true ${scope("r")}
      UNION ALL
      SELECT r.mint, r.ready_at, r.ready_confidence, 'lock_ready', 5, 0, r.ready_mcap_usd, '{}'::jsonb, r.symbol, NULL, false
      FROM conf80_ready r WHERE true ${scope("r")}
      UNION ALL
      SELECT k.mint, k.checked_at,
        ${checkConfidence}, 'market_check', 6, k.id,
        COALESCE(${jsonNumber(sql`k.payload->'snap'->'mcapUsd'`)}, ${jsonNumber(sql`k.payload->'mcapUsd'`)}),
        jsonb_build_object('liq', k.payload->'snap'->'liqUsd'), NULL, NULL, false
      FROM token_checks k WHERE (k.payload ? 'confidence' OR k.payload->'token' ? 'confidence' OR k.payload->'snap' ? 'confidence')
        AND ${qualifyingConfidence(checkConfidence)} ${scope("k")}
      UNION ALL
      SELECT f.mint, w.read_at, w.conf, w.source, w.rank, 0, w.mc, w.snapshot, f.symbol, f.name, false
      FROM wallet_follow_tokens f
      CROSS JOIN LATERAL (VALUES
        (f.market_at, f.confidence, 'wallet_follow', 7, f.current_mcap_usd,
          jsonb_build_object('safety', f.safety, 'momentum', f.momentum, 'flow', f.flow, 'liq', f.liq_usd, 'holders', f.holders)),
        (f.sv_checked_at, f.sv_confidence, 'wallet_survivor', 8, f.sv_mcap_usd,
          jsonb_build_object('safety', f.sv_safety, 'momentum', f.sv_momentum, 'flow', f.sv_flow, 'liq', f.liq_usd, 'holders', f.holders))
      ) w(read_at, conf, source, rank, mc, snapshot)
      WHERE (f.confidence >= ${PRO_MIN_CONFIDENCE} OR f.sv_confidence >= ${PRO_MIN_CONFIDENCE}) ${scope("f")}
      UNION ALL
      SELECT t.mint, COALESCE(t.last_checked_at, t.price_at, t.first_seen_at), t.confidence, 'token', 9, 0,
        t.last_mcap_usd, ${tokenMetrics}, t.symbol, t.name, false FROM tokens t WHERE true ${scope("t")}
      UNION ALL
      SELECT c.mint, c.last_updated_at, c.cur_confidence, 'lock_reading', 10, 0, c.cur_mcap_usd, '{}'::jsonb, c.symbol, NULL, false
      FROM conf80_locks c WHERE true ${scope("c")}
      ${telegram}
      UNION ALL
      SELECT a.mint, a.entry_at, a.confidence, a.source, a.rank, a.ref, a.entry_mcap, a.snapshot, a.symbol, a.name, true
      FROM pro_suggested_alerts a WHERE true ${scope("a")}
    ) candidates
    WHERE conf BETWEEN ${PRO_MIN_CONFIDENCE} AND 100 AND trunc(conf) = conf AND at <= now()
  `;
}

// Prefer the observation that supplied a usable baseline when the same source is saved twice.
export const proEvidenceOrder = sql`at, rank, ref, (mcap IS NOT NULL) DESC, retained DESC,
  mcap DESC NULLS LAST, symbol ASC NULLS LAST, name ASC NULLS LAST`;
