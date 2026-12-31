/**
 * Pipzo V1 selective research capture.
 *
 * Automatic capture runs once per mint, only for:
 *  - a token's first STRONG entry (pipzo.strong_entries_v1), and
 *  - promoted high-confidence first locks (sniper-promoted, or promoted from watch via promotion_hits;
 *    first lock, not a relock; entry confidence >= SELECTIVE_MIN_CONF, default 90).
 * Each capture stores FOMO claims, social posts + summary, PumpFOMO theses (only when PumpFOMO is
 * enabled) and the AI verdict as one dated row in pipzo.research_snapshots_v1, linked to the STRONG entry.
 * Existing caps are reused and never raised: Monid social 100/day, Pipzo AI verdict 40/day (shared).
 * Held Seed sniper tokens and relocks are skipped. Writes only pipzo.*.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";
import { refreshResearchTheses } from "@/lib/fomo/theses";
import { fetchSocialResearch } from "@/lib/social-research/run";
import { loadSocialReport } from "@/lib/social-research/store";
import { fetchPumpTheses, loadPumpTheses } from "@/lib/research/pump-theses";
import { generateV1ThesisVerdict } from "@/lib/v1/thesis-ai";
import { getV01AiCostEstimate } from "@/lib/v01/ai-verdict";

export const SELECTIVE_MIN_CONF = Number(process.env.SELECTIVE_CAPTURE_MIN_CONF || 90);
export const SELECTIVE_SINCE = process.env.SELECTIVE_CAPTURE_SINCE?.trim() || "2026-12-25T04:00:00Z"; // 9:30 AM IST, 25 Dec
const SMOKE = "9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC";

export function pumpFomoEnabled(): boolean {
  return Boolean(process.env.PUMPFOMO_API_KEY?.trim()) && process.env.PUMPFOMO_AUTO_DISABLED !== "1";
}

type Candidate = { mint: string; trigger: "auto_strong" | "auto_promoted_lock" };

export async function selectAutoCandidates(db: AppDb, limit: number): Promise<Candidate[]> {
  const rows = asRows<{ mint: string; trigger: string }>(
    await db.execute(sql`
      WITH strong AS (
        SELECT e.mint, 'auto_strong' AS trigger, e.strong_at AS at
        FROM pipzo.strong_entries_v1 e
        WHERE e.entry_kind = 'first'
      ),
      promoted AS (
        SELECT c.mint, 'auto_promoted_lock' AS trigger, c.locked_at AS at
        FROM public.conf80_locks c
        JOIN public.tokens t ON t.mint = c.mint
        WHERE NOT c.relock
          AND c.entry_confidence >= ${SELECTIVE_MIN_CONF}
          AND c.locked_at >= ${SELECTIVE_SINCE}::timestamptz
          AND (t.sniper_promoted_at IS NOT NULL OR t.promotion_hits IS NOT NULL)
      ),
      u AS (
        SELECT DISTINCT ON (mint) mint, trigger, at FROM (
          SELECT * FROM strong UNION ALL SELECT * FROM promoted
        ) x ORDER BY mint, (trigger = 'auto_strong') DESC
      )
      SELECT u.mint, u.trigger
      FROM u
      JOIN public.tokens t ON t.mint = u.mint
      WHERE NOT t.sniper_hold
        AND u.mint <> ${SMOKE}
        AND NOT EXISTS (
          SELECT 1 FROM pipzo.research_snapshots_v1 s WHERE s.mint = u.mint AND s.trigger LIKE 'auto%'
        )
      ORDER BY u.at DESC
      LIMIT ${limit}
    `),
  );
  return rows.map((r) => ({ mint: String(r.mint), trigger: r.trigger === "auto_strong" ? "auto_strong" : "auto_promoted_lock" }));
}

type Part = { status: string; note?: string };

async function collectFomo(db: AppDb, mint: string) {
  if (!process.env.FOMO_PRIVY_REFRESH_TOKEN?.trim()) return { status: "not_configured", count: null, claims: null };
  const r = await refreshResearchTheses(db, mint).catch(() => ({ ok: false as const, reason: "http_error" as const }));
  if (!r.ok) return { status: r.reason, count: null, claims: null };
  const items = r.log.items.slice(0, 40).map((t) => ({
    id: t.id,
    handle: t.handle,
    text: t.text,
    at: t.at,
    likes: (t as { likes?: number }).likes ?? null,
  }));
  return { status: r.cached ? "ok_cached" : "ok", count: r.log.total ?? items.length, claims: items };
}

async function collectSocial(db: AppDb, mint: string, force: boolean) {
  const key = process.env.MONID_API_KEY?.trim();
  if (!key) return { status: "not_configured", heat: null, summary: null, posts: null };
  // Automatic: reuse a social report from the last 6h instead of spending a Monid fetch.
  if (!force) {
    const [recent] = asRows<{ fresh: boolean }>(
      await db.execute(sql`SELECT EXISTS (SELECT 1 FROM social_reports WHERE mint = ${mint} AND fetched_at > now() - interval '6 hours') AS fresh`),
    );
    if (recent?.fresh !== true) {
      try {
        await fetchSocialResearch(db, key, mint);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "error";
        const status = e instanceof HttpError && e.status === 429 ? (/100 fetches a day/i.test(msg) ? "cap_reached" : "cooldown") : "error";
        const stored = await readSocial(db, mint);
        return { ...stored, status: stored.posts ? status + "_used_stored" : status, note: msg.slice(0, 160) };
      }
    }
  } else {
    try {
      await fetchSocialResearch(db, key, mint);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "error";
      const status = e instanceof HttpError && e.status === 429 ? (/100 fetches a day/i.test(msg) ? "cap_reached" : "cooldown") : "error";
      const stored = await readSocial(db, mint);
      return { ...stored, status: stored.posts ? status + "_used_stored" : status, note: msg.slice(0, 160) };
    }
  }
  return { ...(await readSocial(db, mint)), status: "ok" };
}

async function readSocial(db: AppDb, mint: string) {
  const rep = await loadSocialReport(db, mint).catch(() => null);
  if (!rep) return { heat: null, summary: null, posts: null };
  const story = rep.story as { crowd?: string; narratives?: string[]; redFlags?: string[] } | null;
  const summary = story
    ? [story.crowd, story.narratives?.length ? "Narratives: " + story.narratives.join("; ") : null, story.redFlags?.length ? "Red flags: " + story.redFlags.join("; ") : null]
        .filter(Boolean)
        .join(" ")
        .slice(0, 1200) || null
    : null;
  const posts = (rep.posts ?? []).slice(0, 40).map((p) => ({
    platform: p.platform,
    author: p.author,
    text: p.text.slice(0, 500),
    url: p.url,
    at: p.publishedAt,
    likes: p.likes,
  }));
  return { heat: rep.heat ?? null, summary, posts, fetchedAt: rep.fetchedAt ?? null };
}

async function collectPump(db: AppDb, mint: string) {
  if (!pumpFomoEnabled()) {
    const stored = await loadPumpTheses(db, mint).catch(() => null);
    return { status: "disabled", theses: stored?.items?.length ? stored.items : null };
  }
  const key = process.env.PUMPFOMO_API_KEY!.trim();
  const r = await fetchPumpTheses(db, mint, key).catch(() => null);
  const view = r?.view ?? (await loadPumpTheses(db, mint).catch(() => null));
  const status = r ? (r.limited ? "limited_or_already_today" : view?.status ?? "unknown") : "error";
  return { status, theses: view?.items?.length ? view.items : null };
}

async function collectAi(db: AppDb, mint: string, trigger: "manual" | "latest") {
  const r = await generateV1ThesisVerdict(db, mint, trigger).catch((e) => ({
    ok: false as const,
    status: 500,
    error: e instanceof Error ? e.message.slice(0, 160) : "error",
  }));
  if (!r.ok) return { status: r.status === 429 ? "cap_reached" : "error_" + r.status, verdict: null, note: r.error };
  return { status: "ok", verdict: r.thesis, note: undefined };
}

export async function captureResearchSnapshot(
  db: AppDb,
  mint: string,
  trigger: "auto_strong" | "auto_promoted_lock" | "manual",
) {
  const manual = trigger === "manual";
  const [fomo, social, pump] = await Promise.all([collectFomo(db, mint), collectSocial(db, mint, manual), collectPump(db, mint)]);
  // AI runs last so it can read the freshly stored FOMO / social / PumpFOMO evidence.
  const ai = await collectAi(db, mint, manual ? "latest" : "manual");
  const notes = [social, ai].map((p) => ("note" in p ? p.note : undefined)).filter(Boolean);
  const rows = asRows<{ id: number; captured_at: unknown }>(
    await db.execute(sql`
      INSERT INTO pipzo.research_snapshots_v1 (
        mint, strong_entry_id, trigger, mcap_usd,
        fomo_status, fomo_count, fomo_claims,
        social_status, social_heat, social_summary, social_posts,
        pump_status, pump_theses, ai_status, ai_verdict, notes
      )
      SELECT ${mint},
        (SELECT id FROM pipzo.strong_entries_v1 WHERE mint = ${mint} AND entry_kind = 'first' LIMIT 1),
        ${trigger},
        COALESCE((SELECT last_mcap_usd FROM pipzo.tokens WHERE mint = ${mint}), (SELECT last_mcap_usd FROM public.tokens WHERE mint = ${mint})),
        ${fomo.status}, ${fomo.count}, ${fomo.claims ? JSON.stringify(fomo.claims) : null}::jsonb,
        ${social.status}, ${social.heat}, ${social.summary}, ${social.posts ? JSON.stringify(social.posts) : null}::jsonb,
        ${pump.status}, ${pump.theses ? JSON.stringify(pump.theses) : null}::jsonb,
        ${ai.status}, ${ai.verdict ? JSON.stringify(ai.verdict) : null}::jsonb,
        ${JSON.stringify(notes)}::jsonb
      WHERE ${manual} OR NOT EXISTS (SELECT 1 FROM public.tokens t WHERE t.mint = ${mint} AND t.sniper_hold)
      ON CONFLICT (mint) WHERE trigger LIKE 'auto%' DO NOTHING
      RETURNING id, captured_at
    `),
  );
  return {
    saved: rows.length > 0,
    id: rows[0]?.id ?? null,
    fomo: fomo.status,
    social: social.status,
    pump: pump.status,
    ai: ai.status,
    aiNote: ai.note ?? null,
  };
}

/** Automatic selective capture. Called from the existing social-locks cron (kicked by poll). */
export async function runSelectiveAutoCapture(db: AppDb, opts: { limit?: number; budgetMs?: number } = {}) {
  const deadline = Date.now() + (opts.budgetMs ?? 80_000);
  const cands = await selectAutoCandidates(db, Math.max(1, Math.min(opts.limit ?? 2, 4)));
  const results: Record<string, unknown>[] = [];
  for (const c of cands) {
    if (Date.now() > deadline) break;
    try {
      results.push({ mint: c.mint, trigger: c.trigger, ...(await captureResearchSnapshot(db, c.mint, c.trigger)) });
    } catch (e) {
      results.push({ mint: c.mint, trigger: c.trigger, error: e instanceof Error ? e.message.slice(0, 160) : "error" });
    }
  }
  return { candidates: cands.length, processed: results.length, results };
}

export type ResearchSnapshotView = {
  id: number;
  trigger: string;
  capturedAt: number | null;
  mcap: number | null;
  fomoStatus: string | null;
  fomoCount: number | null;
  fomoClaims: { handle?: string; text?: string; at?: number }[];
  socialStatus: string | null;
  socialHeat: number | null;
  socialSummary: string | null;
  socialPosts: { platform?: string; author?: string | null; text?: string; url?: string | null }[];
  pumpStatus: string | null;
  pumpTheses: { author?: string; text?: string }[];
  aiStatus: string | null;
  aiVerdict: { verdict?: string; thesisScore?: number | null; ceilingLabel?: string | null; reasoning?: string; summary?: string } | null;
};

export async function listResearchSnapshots(db: AppDb, mint: string, limit = 20): Promise<ResearchSnapshotView[]> {
  const safe=Number.isFinite(limit)?Math.min(20,Math.max(2,Math.floor(limit))):20;
  const rows = asRows<Record<string, unknown>>(
    await db.execute(sql`WITH earliest AS MATERIALIZED(SELECT * FROM pipzo.research_snapshots_v1 WHERE mint=${mint} AND captured_at<=now() ORDER BY captured_at,id LIMIT 1), newest AS MATERIALIZED(SELECT * FROM pipzo.research_snapshots_v1 WHERE mint=${mint} AND captured_at<=now() ORDER BY captured_at DESC,id DESC LIMIT ${safe-1}) SELECT * FROM earliest UNION ALL SELECT * FROM newest WHERE id NOT IN (SELECT id FROM earliest) ORDER BY captured_at,id`),
  );
  const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return rows.map((r) => ({
    id: Number(r.id),
    trigger: String(r.trigger),
    capturedAt: asDate(r.captured_at)?.getTime() ?? null,
    mcap: asNumber(r.mcap_usd),
    fomoStatus: r.fomo_status == null ? null : String(r.fomo_status),
    fomoCount: asNumber(r.fomo_count),
    fomoClaims: arr(r.fomo_claims),
    socialStatus: r.social_status == null ? null : String(r.social_status),
    socialHeat: asNumber(r.social_heat),
    socialSummary: r.social_summary == null ? null : String(r.social_summary),
    socialPosts: arr(r.social_posts),
    pumpStatus: r.pump_status == null ? null : String(r.pump_status),
    pumpTheses: arr(r.pump_theses),
    aiStatus: r.ai_status == null ? null : String(r.ai_status),
    aiVerdict: r.ai_verdict && typeof r.ai_verdict === "object" ? (r.ai_verdict as ResearchSnapshotView["aiVerdict"]) : null,
  }));
}

export async function aiCapStatus(db: AppDb) {
  const est = await getV01AiCostEstimate(db);
  return { today: est.todayCalls, cap: est.dailyCap };
}
