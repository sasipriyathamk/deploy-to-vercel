/**
 * One read of the locks the review page already shows, plus the stored path around each lock.
 * No provider calls and no writes. The heavy read is cached for a minute; notes are always fresh.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { INTEL_MAX_MCAP_USD, INTEL_MIN_CONF } from "@/lib/intel/gate";
import { WALLET_ORIGIN_SQL } from "@/lib/sources/enabled";
import { freshestMcap, MC_OK_SQL, NOT_MAJOR_SQL, outcomeOf } from "@/lib/ui/data";
import type { DeepnetsReview } from "@/lib/ui/deepnets";
import { reviewFromRow } from "@/lib/ui/deepnets-data";
import {
  PLAYGROUND_BOARD,
  activityFlag,
  buildStages,
  confBand,
  dippedThenRecovered,
  hoursBetween,
  istDay,
  mcBand,
  mergeWallets,
  migrationClock,
  peakBucket,
  suspectPeak,
  tokenVerdict,
  walletNote,
  type PlaygroundPayload,
  type PlayNote,
  type PlayToken,
  type RawMile,
  type RawSnap,
  type WalletIn,
} from "@/lib/playground/model";

const FILTERS = `${MC_OK_SQL} AND ${NOT_MAJOR_SQL} AND ${WALLET_ORIGIN_SQL}`;
const TTL_MS = 60_000;

type Cache = { at: number; tokens: PlayToken[]; reviews: Record<string, DeepnetsReview> };
let cache: Cache | null = null;

export function invalidatePlayground(): void {
  cache = null;
}

const ms = (v: unknown): number | null => asDate(v)?.getTime() ?? null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const bool = (v: unknown): boolean => v === true || v === "t" || v === "true";
const num = (v: unknown): number | null => asNumber(v);

function group<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

type SnapRow = Record<string, unknown> & { mint: string };
function snapOf(r: Record<string, unknown>): RawSnap {
  return {
    kind: String(r.kind ?? ""),
    at: ms(r.at),
    mcap: num(r.mcap),
    liq: num(r.liq),
    holders: num(r.holders),
    momentum: num(r.momentum),
    smart: num(r.smart),
    kol: num(r.kol),
    volH1: num(r.vol_h1),
    volMc: num(r.vol_mc),
    graduated: r.graduated == null ? null : bool(r.graduated),
  };
}

function milesOf(raw: unknown): RawMile[] {
  const rows = asJson<unknown[]>(raw) ?? (Array.isArray(raw) ? raw : []);
  if (!Array.isArray(rows)) return [];
  const out: RawMile[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const at = Date.parse(String(m.at ?? ""));
    if (!Number.isFinite(at)) continue;
    out.push({
      kind: String(m.kind ?? ""),
      at,
      mcap: num(m.mcap),
      off: num(m.off),
      note: str(m.note),
    });
  }
  return out.slice(0, 40);
}

function cachedLists(raw: string | null): { tag: "smart" | "kol"; address: string; name: string | null }[] {
  if (!raw) return [];
  let parsed: { smart?: unknown; kol?: unknown } | null = null;
  try { parsed = JSON.parse(raw) as { smart?: unknown; kol?: unknown }; } catch { return []; }
  const take = (list: unknown, tag: "smart" | "kol") => {
    if (!Array.isArray(list)) return [];
    return list.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const address = typeof row.address === "string" ? row.address.trim() : "";
      if (!address) return [];
      const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : null;
      return [{ tag, address, name }];
    });
  };
  return [...take(parsed?.smart, "smart"), ...take(parsed?.kol, "kol")];
}

function labelsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string") return v.replace(/[{}"]/g, "").split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

async function loadTokens(db: AppDb): Promise<{ tokens: PlayToken[]; reviews: Record<string, DeepnetsReview> }> {
  const [lockRows, snapRows, probeRows, lifeRows, buyRows, followRows, bookRows, cacheRows, proRows, intelRows, reviewRows] = await Promise.all([
    db.execute(sql.raw(`
      SELECT t.mint, t.symbol, t.name, t.image_url, t.first_seen_at, t.first_seen_mcap_usd, t.confidence,
        t.graduated, t.pair_created_at, t.last_mcap_usd, t.last_liq_usd, t.total_holders, t.price_at, t.last_checked_at,
        t.gmgn->>'momentum' AS gmgn_mom, t.gmgn->>'holderCount' AS gmgn_holders,
        c.locked_at, c.first_locked_at, c.entry_confidence, c.entry_mcap_usd, c.entry_liq_usd, c.entry_momentum,
        c.peak_mcap_usd, c.peak_at, c.cur_mcap_usd, c.last_updated_at, c.hit_2x_at, c.relock, c.pre_graduation,
        l.mcap_usd AS live_mcap, l.price_at AS live_at
      FROM tokens t
      JOIN conf80_locks c ON c.mint = t.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE ${FILTERS}
      ORDER BY c.locked_at DESC`)),
    db.execute(sql.raw(`
      SELECT s.mint, s.kind, s.completed_at AS at,
        COALESCE((s.fields->'mcap_usd'->>'v')::float8, (s.keel_state->>'mcap_usd')::float8) AS mcap,
        COALESCE((s.fields->'liq_usd'->>'v')::float8, (s.keel_state->>'liq_usd')::float8) AS liq,
        COALESCE((s.fields->'holder_count'->>'v')::float8, (s.keel_state->'gmgn'->>'holderCount')::float8, (s.keel_state->>'total_holders')::float8) AS holders,
        (s.keel_state->'gmgn'->>'momentum')::float8 AS momentum,
        COALESCE((s.fields->'smart_count'->>'v')::float8, (s.keel_state->'gmgn'->>'smartDegen')::float8) AS smart,
        COALESCE((s.fields->'renowned_count'->>'v')::float8, (s.keel_state->'gmgn'->>'renowned')::float8) AS kol,
        COALESCE((s.fields->'vol_h1'->>'v')::float8, (s.keel_state->>'vol_h1')::float8) AS vol_h1,
        CASE WHEN jsonb_typeof(s.keel_state->'graduated') = 'boolean' THEN (s.keel_state->>'graduated') ELSE NULL END AS graduated
      FROM capture_snapshots s
      JOIN conf80_locks c ON c.mint = s.mint
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE s.completed_at IS NOT NULL
        AND s.kind IN ('discovery', 'lock', 'f15', 'f60', 'f360', 'trigger')
        AND ${FILTERS}
      ORDER BY s.mint, s.completed_at`)),
    db.execute(sql.raw(`
      SELECT c.mint, slot.slot, h.observed_at AS at, h.mcap_usd AS mcap, h.liq_usd AS liq, h.holder_count AS holders,
        h.momentum, h.smart_degen_count AS smart, h.renowned_count AS kol, h.vol_mcap AS vol_mc
      FROM conf80_locks c
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      JOIN LATERAL (
        SELECT * FROM (VALUES
          ('m30'::text, c.locked_at + interval '20 minutes', c.locked_at + interval '50 minutes', c.locked_at + interval '30 minutes'),
          ('h3', c.locked_at + interval '3 hours', c.locked_at + interval '4 hours 30 minutes', c.locked_at + interval '3 hours 30 minutes')
        ) AS v(slot, t0, t1, target)
      ) slot ON true
      JOIN LATERAL (
        SELECT observed_at, mcap_usd, liq_usd, holder_count, momentum, smart_degen_count, renowned_count, vol_mcap
        FROM token_score_history h
        WHERE h.mint = c.mint AND h.observed_at >= slot.t0 AND h.observed_at < slot.t1
        ORDER BY abs(extract(epoch FROM (h.observed_at - slot.target)))
        LIMIT 1
      ) h ON true
      WHERE ${FILTERS}`)),
    db.execute(sql.raw(`
      SELECT lc.mint, (
        SELECT jsonb_agg(jsonb_build_object(
          'kind', m->>'kind', 'at', m->>'at', 'mcap', m->'mcapUsd', 'off', m->'offPeakPct',
          'note', left(COALESCE(m->>'note', ''), 80)
        ) ORDER BY m->>'at')
        FROM jsonb_array_elements(COALESCE(lc.memory->'milestones', '[]'::jsonb)) m
        WHERE m->>'kind' IN ('dip', 'recovery', 'gain_2x', 'gain_3x', 'gain_5x', 'giveback', 'dead')
      ) AS miles
      FROM token_lifecycle lc
      JOIN conf80_locks c ON c.mint = lc.mint
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE ${FILTERS}`)),
    db.execute(sql.raw(`
      SELECT r.mint, r.wallet, COALESCE(NULLIF(btrim(w.label), ''), '') AS label,
        min(COALESCE(r.block_time, r.ingested_at)) AS at, sum(abs(r.sol_delta)) AS sol
      FROM raw_events r
      JOIN wallets w ON w.address = r.wallet
      JOIN conf80_locks c ON c.mint = r.mint
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE r.side = 'buy' AND COALESCE(r.err, false) = false AND ${FILTERS}
      GROUP BY r.mint, r.wallet, w.label`)),
    db.execute(sql.raw(`
      SELECT f.mint, f.wallet,
        COALESCE(NULLIF(btrim(w.label), ''), NULLIF(btrim(fw.label), ''), '') AS label,
        f.first_buy_at AS at, f.first_buy_sol AS sol, f.first_buy_usd AS usd
      FROM wallet_follow_tokens f
      JOIN conf80_locks c ON c.mint = f.mint
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      LEFT JOIN wallets w ON w.address = f.wallet
      LEFT JOIN wallet_follow_wallets fw ON fw.address = f.wallet
      WHERE ${FILTERS}`)),
    db.execute(sql.raw(`
      SELECT u.mint, sw.address,
        COALESCE(NULLIF(btrim(sw.label), ''), NULLIF(btrim(sw.name), '')) AS name,
        sw.labels, sw.winrate_30d, sw.pnl_30d, sw.profit_30d, sw.buys_30d
      FROM smart_wallets sw
      CROSS JOIN LATERAL unnest(sw.seen_mints) AS u(mint)
      JOIN conf80_locks c ON c.mint = u.mint
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE ${FILTERS}`)),
    db.execute(sql.raw(`
      SELECT substring(g.k from 9) AS mint, g.v
      FROM gmgn_state g
      JOIN conf80_locks c ON c.mint = substring(g.k from 9)
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE g.k LIKE 'wallets:%' AND ${FILTERS}`)),
    db.execute(sql.raw(`
      SELECT p.mint, p.entry_at, p.confidence, p.entry_mcap
      FROM pro_suggested_alerts p
      JOIN conf80_locks c ON c.mint = p.mint
      JOIN tokens t ON t.mint = c.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      WHERE ${FILTERS}`)),
    db.execute(sql.raw(`
      SELECT DISTINCT e.mint
      FROM intel_entries e
      LEFT JOIN multi_intel m ON m.mint = e.mint
      JOIN conf80_locks c ON c.mint = e.mint
      WHERE e.excluded_at IS NULL
        AND (e.snapshot->>'conf')::float8 >= ${INTEL_MIN_CONF}
        AND (e.entry_source = 'lock' OR COALESCE(m.wallet_count, 0) >= 2)`)),
    db.execute(sql`
      SELECT d.mint, d.status, d.wallet_supply_pct, d.safe_liquidity, d.note
      FROM keel_deepnets_reviews d
      JOIN conf80_locks c ON c.mint = d.mint`),
  ]);

  const snaps = group(asRows<SnapRow>(snapRows).map((r) => ({ ...snapOf(r), mint: String(r.mint) })), (r) => r.mint);
  const probes = group(asRows<Record<string, unknown>>(probeRows), (r) => String(r.mint));
  const lives = new Map(asRows<Record<string, unknown>>(lifeRows).map((r) => [String(r.mint), milesOf(r.miles)]));
  const buys = group(asRows<Record<string, unknown>>(buyRows), (r) => String(r.mint));
  const follows = group(asRows<Record<string, unknown>>(followRows), (r) => String(r.mint));
  const books = group(asRows<Record<string, unknown>>(bookRows), (r) => String(r.mint));
  const caches = new Map(asRows<Record<string, unknown>>(cacheRows).map((r) => [String(r.mint), cachedLists(str(r.v))]));
  const pros = new Map(asRows<Record<string, unknown>>(proRows).map((r) => [String(r.mint), r]));
  const intel = new Set(asRows<Record<string, unknown>>(intelRows).map((r) => String(r.mint)));
  const reviews: Record<string, DeepnetsReview> = {};
  for (const r of asRows<Record<string, unknown>>(reviewRows)) {
    const row = reviewFromRow(r);
    if (row) reviews[row.mint] = row;
  }

  const tokens = asRows<Record<string, unknown>>(lockRows).map((r) => {
    const mint = String(r.mint);
    const lockAt = ms(r.locked_at) ?? 0;
    const entry = num(r.entry_mcap_usd);
    const now = freshestMcap([
      { mc: num(r.last_mcap_usd), at: ms(r.last_checked_at) ?? ms(r.price_at) },
      { mc: num(r.cur_mcap_usd), at: ms(r.last_updated_at) },
      { mc: num(r.live_mcap), at: ms(r.live_at) },
    ]);
    const peakMc = num(r.peak_mcap_usd);
    const hit2x = r.hit_2x_at != null;
    let peakX = entry && entry > 0 ? Math.max(peakMc ?? 0, now.mc ?? 0) / entry || null : null;
    if (hit2x && peakX != null) peakX = Math.max(peakX, 2);
    const peakAt = ms(r.peak_at);
    const hoursToPeak = hoursBetween(lockAt, peakAt);
    const suspect = suspectPeak(peakX);
    const mintSnaps = (snaps.get(mint) ?? [])
      .filter((s) => s.kind !== "trigger")
      .concat((snaps.get(mint) ?? []).filter((s) => s.kind === "trigger").slice(0, 4));
    const gradSnapAt = mintSnaps.find((s) => s.graduated === true && s.at != null && s.at > lockAt)?.at ?? null;
    const clock = migrationClock({
      pre: bool(r.pre_graduation),
      graduated: bool(r.graduated),
      lockAt,
      pairAt: ms(r.pair_created_at),
      gradSnapAt,
    });
    const probeList = probes.get(mint) ?? [];
    const m30 = probeList.find((p) => p.slot === "m30");
    const h3 = probeList.find((p) => p.slot === "h3");
    const toProbe = (p: Record<string, unknown> | undefined): RawSnap | null => p ? { ...snapOf(p), kind: String(p.slot) } : null;
    const miles = lives.get(mint) ?? [];
    const built = buildStages({
      lockAt,
      seenAt: ms(r.first_seen_at),
      seenMc: num(r.first_seen_mcap_usd),
      entry,
      lockLiq: num(r.entry_liq_usd),
      lockMom: num(r.entry_momentum),
      peakX,
      peakAt,
      peakMc,
      hit2xAt: ms(r.hit_2x_at),
      nowMc: now.mc,
      nowAt: now.at,
      nowLiq: num(r.last_liq_usd),
      nowHolders: num(r.gmgn_holders) ?? num(r.total_holders),
      nowMom: num(r.gmgn_mom),
      suspect,
      migratedAt: clock.at,
      migSource: clock.source,
      snaps: mintSnaps,
      probes: { m30: toProbe(m30), h3: toProbe(h3) },
      miles,
      relock: bool(r.relock),
      firstLockAt: ms(r.first_locked_at),
    });
    const walletIns: WalletIn[] = [];
    for (const b of buys.get(mint) ?? []) {
      walletIns.push({
        address: String(b.wallet), name: str(b.label), tag: "tracked", via: "buy",
        at: ms(b.at), sol: num(b.sol), usd: null, win30: null, pnl30: null, profit30: null, buys30: null,
      });
    }
    for (const f of follows.get(mint) ?? []) {
      walletIns.push({
        address: String(f.wallet), name: str(f.label), tag: "follow", via: "follow",
        at: ms(f.at), sol: num(f.sol), usd: num(f.usd), win30: null, pnl30: null, profit30: null, buys30: null,
      });
    }
    for (const c of caches.get(mint) ?? []) {
      walletIns.push({
        address: c.address, name: c.name, tag: c.tag, via: "cache",
        at: null, sol: null, usd: null, win30: null, pnl30: null, profit30: null, buys30: null,
      });
    }
    for (const b of books.get(mint) ?? []) {
      const labels = labelsOf(b.labels);
      const tag = labels.includes("kol") ? "kol" : "smart";
      walletIns.push({
        address: String(b.address), name: str(b.name), tag, via: "book",
        at: null, sol: null, usd: null, win30: num(b.winrate_30d), pnl30: num(b.pnl_30d), profit30: num(b.profit_30d), buys30: num(b.buys_30d),
      });
    }
    const merged = mergeWallets(walletIns);
    const smartPath = [
      { label: "lock", n: built.base.smart },
      { label: "migration", n: built.phase.mig?.smart ?? null },
      { label: "peak", n: built.phase.peak?.smart ?? null },
    ];
    const pro = pros.get(mint);
    const hit2xAt = ms(r.hit_2x_at);
    const token: PlayToken = {
      mint,
      symbol: str(r.symbol) ?? mint.slice(0, 4),
      name: str(r.name),
      image: str(r.image_url),
      lockAt,
      lockDay: lockAt ? istDay(lockAt) : "",
      conf: num(r.entry_confidence) ?? 0,
      confBand: confBand(num(r.entry_confidence) ?? 0),
      entry,
      mcBand: mcBand(entry),
      mig: bool(r.pre_graduation) ? "pre" : "post",
      migrated: clock.migrated,
      migratedAt: clock.at,
      migSource: clock.source,
      hoursToMig: hoursBetween(lockAt, clock.at),
      peakX,
      peakAt,
      hoursToPeak,
      peakBucket: peakBucket(hit2x || (peakX != null && peakX >= 2), hoursToPeak),
      nowX: entry && entry > 0 && now.mc != null ? now.mc / entry : null,
      nowMc: now.mc,
      outcome: outcomeOf(entry, now.mc, peakX, hit2x),
      logOnly: entry != null && entry > INTEL_MAX_MCAP_USD,
      relock: bool(r.relock),
      suspect,
      verdict: tokenVerdict(built.base.momentum, built.held),
      held: built.held,
      activity: built.activity || activityFlag(
        built.stages.find((s) => s.key === "h3")?.volMc ?? null,
        (() => {
          const smart = built.stages.find((s) => s.key === "h3")?.smart;
          return smart != null && built.base.smart != null ? smart - built.base.smart : null;
        })(),
      ),
      dipRecover: dippedThenRecovered(miles, hit2xAt, peakX),
      intel: intel.has(mint),
      pro: pro ? { conf: num(pro.confidence) ?? 0, at: ms(pro.entry_at) ?? 0, entry: num(pro.entry_mcap) } : null,
      phase: built.phase,
      stages: built.stages,
      wallets: merged.wallets,
      walletMore: merged.more,
      walletNote: "",
      smartPath,
    };
    token.walletNote = walletNote(token, merged.wallets, merged.more);
    return token;
  });

  const visible = new Set(tokens.map((t) => t.mint));
  for (const mint of Object.keys(reviews)) if (!visible.has(mint)) delete reviews[mint];
  return { tokens, reviews };
}

export async function loadNotes(db: AppDb, mints: string[]): Promise<PlayNote[]> {
  const ids = [...new Set([...mints, PLAYGROUND_BOARD])];
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT id, target_id, body, tag, topic, created_at, updated_at
    FROM keel_notes
    WHERE target_type = 'token'
      AND target_id IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
    ORDER BY created_at DESC
    LIMIT 500`));
  return rows.map((r) => {
    const target = String(r.target_id);
    const board = target === PLAYGROUND_BOARD;
    return {
      id: Number(r.id),
      scope: board ? "board" : "token",
      mint: board ? null : target,
      body: String(r.body ?? ""),
      tag: str(r.tag),
      topic: str(r.topic),
      createdAt: ms(r.created_at) ?? 0,
      updatedAt: ms(r.updated_at) ?? 0,
    };
  });
}

export async function loadPlayground(db: AppDb): Promise<PlaygroundPayload> {
  const now = Date.now();
  if (!cache || now - cache.at > TTL_MS) {
    cache = { at: now, ...(await loadTokens(db)) };
  }
  const notes = await loadNotes(db, cache.tokens.map((t) => t.mint));
  return { tokens: cache.tokens, notes, reviews: cache.reviews, loadedAt: now };
}
