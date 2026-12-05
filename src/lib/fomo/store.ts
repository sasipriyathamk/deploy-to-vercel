/** DB access for the FOMO panel: cache, per-lock shadow snapshots, rotated refresh token, fallback credit usage. Display only. */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import type { SourceName, Usage } from "@/lib/fomo/sources";

export const fingerprint = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 16);
const month = (now = new Date()) => now.toISOString().slice(0, 7);

export async function readCache<T>(db: AppDb, mint: string): Promise<{ body: T; fetchedAt: number } | null> {
  const row = asRows<Record<string, unknown>>(await db.execute(sql`SELECT body, fetched_at FROM fomo_cache WHERE mint = ${mint}`))[0];
  if (!row) return null;
  const body = asJson<T>(row.body);
  const at = asDate(row.fetched_at)?.getTime();
  return body && at ? { body, fetchedAt: at } : null;
}

export async function writeCache(db: AppDb, mint: string, body: unknown): Promise<void> {
  await db.execute(sql`INSERT INTO fomo_cache (mint, body, fetched_at) VALUES (${mint}, ${JSON.stringify(body)}::jsonb, now())
    ON CONFLICT (mint) DO UPDATE SET body = EXCLUDED.body, fetched_at = EXCLUDED.fetched_at`);
}

/** Thesis totals for many mints, from cache only (used by /callouts; never triggers a fetch). */
export async function cachedThesisCounts(db: AppDb, mints: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!mints.length) return out;
  const rows = asRows<Record<string, unknown>>(
    await db.execute(sql`SELECT mint, (body->>'totalTheses') AS n FROM fomo_cache WHERE mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})`),
  );
  for (const r of rows) {
    const n = asNumber(r.n);
    if (n != null) out.set(String(r.mint), n);
  }
  return out;
}

export type Anchor = { kind: "lock" | "intel" | null; at: number | null; mcapNow: number | null };

/** Eligible tokens only: a Conf80 lock, or a Keel Intel entry. Anything else returns kind null (no FOMO fetch). */
export async function loadAnchor(db: AppDb, mint: string): Promise<Anchor> {
  const lock = asRows<Record<string, unknown>>(await db.execute(sql`SELECT locked_at FROM conf80_locks WHERE mint = ${mint}`))[0];
  const now = asNumber(asRows<Record<string, unknown>>(await db.execute(sql`SELECT last_mcap_usd FROM tokens WHERE mint = ${mint}`))[0]?.last_mcap_usd);
  const lockAt = asDate(lock?.locked_at)?.getTime();
  if (lockAt) return { kind: "lock", at: lockAt, mcapNow: now };
  const intel = asRows<Record<string, unknown>>(await db.execute(sql`SELECT entry_at FROM intel_entries WHERE mint = ${mint}`))[0];
  const intelAt = asDate(intel?.entry_at)?.getTime();
  if (intelAt) return { kind: "intel", at: intelAt, mcapNow: now };
  return { kind: null, at: null, mcapNow: now };
}

export type SnapshotRow = {
  mint: string;
  lockAt: number;
  minsAfterLock: number;
  preLockTheses: number | null;
  preLockAuthors: number | null;
  preLockCapped: boolean;
  post30Theses: number | null;
  post30Authors: number | null;
  post30Capped: boolean;
  totalTheses: number | null;
  tapeBuyUsd30m: number | null;
  tapeSellUsd30m: number | null;
  tapeNetUsd30m: number | null;
  tapeCovers30m: boolean;
  holdersTotal: number | null;
  top10ValueUsd: number | null;
  top1ShareOfTop10: number | null;
  top10PctOfMcap: number | null;
  raw: unknown;
};

/** Shadow record only. Throttled to one row per mint per hour, plus one "complete" row once the 30 minute window has fully passed. */
export async function recordSnapshot(db: AppDb, s: SnapshotRow): Promise<boolean> {
  const recent = asRows<Record<string, unknown>>(
    await db.execute(sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE mins_after_lock >= 30 AND tape_covers_30m)::int AS done
      FROM fomo_lock_snapshots WHERE mint = ${s.mint} AND (captured_at > now() - interval '60 minutes' OR (mins_after_lock >= 30 AND tape_covers_30m))`),
  )[0];
  const completeNow = s.minsAfterLock >= 30 && s.tapeCovers30m;
  const hasRecent = (asNumber(recent?.n) ?? 0) > 0;
  const hasComplete = (asNumber(recent?.done) ?? 0) > 0;
  if (completeNow ? hasComplete : hasRecent) return false;
  await db.execute(sql`INSERT INTO fomo_lock_snapshots (mint, lock_at, mins_after_lock, pre_lock_theses, pre_lock_authors, pre_lock_capped,
      post30_theses, post30_authors, post30_capped, total_theses, tape_buy_usd_30m, tape_sell_usd_30m, tape_net_usd_30m, tape_covers_30m,
      holders_total, top10_value_usd, top1_share_of_top10, top10_pct_of_mcap, raw)
    VALUES (${s.mint}, ${new Date(s.lockAt).toISOString()}, ${s.minsAfterLock}, ${s.preLockTheses}, ${s.preLockAuthors}, ${s.preLockCapped},
      ${s.post30Theses}, ${s.post30Authors}, ${s.post30Capped}, ${s.totalTheses}, ${s.tapeBuyUsd30m}, ${s.tapeSellUsd30m}, ${s.tapeNetUsd30m}, ${s.tapeCovers30m},
      ${s.holdersTotal}, ${s.top10ValueUsd}, ${s.top1ShareOfTop10}, ${s.top10PctOfMcap}, ${JSON.stringify(s.raw ?? {})}::jsonb)`);
  return true;
}

/** A rotated Privy refresh token is used only while the env value it replaced is still the current one. */
export async function readRotated(db: AppDb, envToken: string): Promise<string | null> {
  const row = asRows<Record<string, unknown>>(await db.execute(sql`SELECT refresh_token, env_fingerprint FROM fomo_session_state WHERE id = 1`))[0];
  if (!row || row.env_fingerprint !== fingerprint(envToken)) return null;
  return typeof row.refresh_token === "string" && row.refresh_token ? row.refresh_token : null;
}

export async function writeRotated(db: AppDb, envToken: string, next: string): Promise<void> {
  await db.execute(sql`INSERT INTO fomo_session_state (id, refresh_token, env_fingerprint, rotated_at) VALUES (1, ${next}, ${fingerprint(envToken)}, now())
    ON CONFLICT (id) DO UPDATE SET refresh_token = EXCLUDED.refresh_token, env_fingerprint = EXCLUDED.env_fingerprint, rotated_at = now()`);
}

export function dbUsage(db: AppDb): Usage {
  return {
    async spent(source: SourceName) {
      const row = asRows<Record<string, unknown>>(await db.execute(sql`SELECT credits FROM fomo_fallback_usage WHERE source = ${source} AND month = ${month()}`))[0];
      return asNumber(row?.credits) ?? 0;
    },
    async add(source: SourceName, credits: number) {
      await db.execute(sql`INSERT INTO fomo_fallback_usage (source, month, calls, credits) VALUES (${source}, ${month()}, 1, ${credits})
        ON CONFLICT (source, month) DO UPDATE SET calls = fomo_fallback_usage.calls + 1, credits = fomo_fallback_usage.credits + EXCLUDED.credits, updated_at = now()`);
    },
  };
}
