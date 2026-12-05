/** Callout candidates from stored Keel data only (conf80_locks + tokens + lifecycle + lock snapshot + token_socials + FOMO cache). No provider calls. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { cachedThesisCounts } from "@/lib/fomo/store";
import { WALLET_ORIGIN_SQL } from "@/lib/sources/enabled";
import { belowLockPct, classify, type CalloutGroup } from "@/lib/callouts/group";

export type CalloutRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  lockedAt: string;
  conf: number | null;
  entryMcap: number | null;
  curMcap: number | null;
  peakMcap: number | null;
  xNow: number | null;
  xPeak: number | null;
  hit2x: boolean;
  momentumAtLock: number | null;
  momentumNow: number | null;
  holders: number | null;
  holdersAtLock: number | null;
  volMc: number | null;
  liqUsd: number | null;
  kol: number | null;
  smart: number | null;
  top10: number | null;
  bundlerPct: number | null;
  stage: string | null;
  archetype: string | null;
  pumpfun: boolean;
  boosted: boolean;
  relock: boolean;
  description: string | null;
  fomoTheses: number | null;
  group: CalloutGroup;
  reasons: string[];
  watchType: boolean;
  allowedAtLock: boolean;
  belowLockPct: number | null;
};

const n = asNumber;
const rec = (v: unknown): Record<string, unknown> => {
  if (typeof v === "string") {
    try { return rec(JSON.parse(v)); } catch { return {}; }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};
const bool = (v: unknown) => v === true || v === "t" || v === "true";

export async function loadCallouts(db: AppDb): Promise<CalloutRow[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT c.mint, COALESCE(c.symbol, t.symbol) AS symbol, t.name, t.image_url, c.locked_at, c.entry_confidence, c.entry_mcap_usd, c.cur_mcap_usd,
      c.peak_mcap_usd, c.peak_gain_pct, c.hit_2x_at, c.entry_momentum, c.relock, t.gmgn, t.last_mcap_usd, t.last_liq_usd, t.last_vol_h1,
      t.top10_pct, t.discovery_sources::text AS ds, l.archetype, l.stage,
      s.fields->'smart_count'->>'v' AS sm_snap, s.fields->'renowned_count'->>'v' AS kol_snap, s.fields->'holder_count'->>'v' AS holders_snap,
      s.fields->'bundler_pct'->>'v' AS bundler_snap,
      soc.description, (jsonb_array_length(COALESCE(soc.boosts, '[]'::jsonb)) > 0) AS boosted
    FROM conf80_locks c
    LEFT JOIN tokens t ON t.mint = c.mint
    LEFT JOIN token_lifecycle l ON l.mint = c.mint
    LEFT JOIN token_socials soc ON soc.mint = c.mint
    LEFT JOIN LATERAL (SELECT fields FROM capture_snapshots x WHERE x.mint = c.mint AND x.kind = 'lock' ORDER BY x.id LIMIT 1) s ON true
    WHERE ${sql.raw(WALLET_ORIGIN_SQL)}
    ORDER BY c.locked_at DESC`));
  const counts = await cachedThesisCounts(db, rows.map((r) => String(r.mint))).catch(() => new Map<string, number>());
  return rows.map((r) => {
    const g = rec(r.gmgn);
    const entry = n(r.entry_mcap_usd);
    const cur = n(r.last_mcap_usd) ?? n(r.cur_mcap_usd);
    const peak = Math.max(n(r.peak_mcap_usd) ?? 0, cur ?? 0) || null;
    const kol = n(r.kol_snap) ?? n(g.renowned);
    const smart = n(r.sm_snap) ?? n(g.smartDegen);
    const mint = String(r.mint);
    const launchpad = typeof g.launchpad === "string" ? g.launchpad : "";
    const pumpfun = /pump/i.test(launchpad) || mint.endsWith("pump");
    const boosted = bool(r.boosted) || String(r.ds ?? "").includes("dex_boost");
    const volMcap = n(g.volMcap);
    const bundlerSnap = n(r.bundler_snap);
    const input = {
      conf: n(r.entry_confidence), entryMcap: entry, curMcap: cur, momentum: n(r.entry_momentum),
      archetype: (r.archetype as string | null) ?? null, pumpfun, kol, smart, relock: bool(r.relock), boosted, stage: (r.stage as string | null) ?? null,
    };
    const v = classify(input);
    return {
      mint, symbol: (r.symbol as string | null) ?? null, name: (r.name as string | null) ?? null, imageUrl: (r.image_url as string | null) ?? null,
      lockedAt: asDate(r.locked_at)!.toISOString(), conf: input.conf, entryMcap: entry, curMcap: cur, peakMcap: peak,
      xNow: entry && cur != null ? cur / entry : null, xPeak: entry && peak ? peak / entry : null,
      hit2x: r.hit_2x_at != null || (n(r.peak_gain_pct) ?? 0) >= 100 || Boolean(entry && peak && peak >= 2 * entry),
      momentumAtLock: input.momentum, momentumNow: n(g.momentum), holders: n(g.holderCount), holdersAtLock: n(r.holders_snap),
      volMc: volMcap ?? (cur && n(r.last_vol_h1) != null ? (n(r.last_vol_h1) as number) / cur : null),
      liqUsd: n(r.last_liq_usd) ?? n(g.liqUsd), kol, smart, top10: n(r.top10_pct) ?? (n(g.top10Rate) != null ? (n(g.top10Rate) as number) * 100 : null),
      bundlerPct: bundlerSnap ?? (n(g.bundlerRate) != null ? (n(g.bundlerRate) as number) * 100 : null),
      stage: input.stage, archetype: input.archetype, pumpfun, boosted, relock: input.relock,
      description: typeof r.description === "string" && r.description.trim() ? r.description.trim().slice(0, 200) : null,
      fomoTheses: counts.get(mint) ?? null,
      group: v.group, reasons: v.reasons, watchType: v.watchType, allowedAtLock: v.allowedAtLock, belowLockPct: belowLockPct(input),
    } satisfies CalloutRow;
  });
}

export type GroupStat = { n: number; hit12: number; hit15: number; hit2: number; dead: number; medianPeakX: number | null };

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Track record of a set of locks from stored data: share that peaked at 1.2x / 1.5x / 2x, share now in stage dead, median peak multiple. */
export function groupStat(rows: CalloutRow[]): GroupStat {
  const nn = rows.length;
  const pct = (k: number) => (nn ? Math.round((k / nn) * 100) : 0);
  return {
    n: nn,
    hit12: pct(rows.filter((r) => (r.xPeak ?? 0) >= 1.2).length),
    hit15: pct(rows.filter((r) => (r.xPeak ?? 0) >= 1.5).length),
    hit2: pct(rows.filter((r) => r.hit2x).length),
    dead: pct(rows.filter((r) => r.stage === "dead").length),
    medianPeakX: median(rows.map((r) => r.xPeak).filter((x): x is number => x != null)),
  };
}
