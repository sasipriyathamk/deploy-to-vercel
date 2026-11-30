/**
 * Refresh Dex paid / CTO / socials for Keel tokens. Display only.
 *
 * Sources (all free):
 *   GET /orders/v1/solana/{mint}     type, status, paymentTimestamp, boosts
 *   GET /community-takeovers/latest/v1  claimDate + socials (latest few only)
 *   GET /token-profiles/latest/v1, /token-boosts/latest/v1, /ads/latest/v1
 *   Dex pair socials already stored in market_cache (`dex:{mint}`)
 *   Capture snapshot twitter/telegram when present; no extra GMGN call
 *
 * Pump.fun coin metadata is not used: the frontend API 404s from Vercel.
 * Paying wallet is not in any of these payloads.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asJson, asRows } from "@/lib/db/rows";
import { readCache } from "@/lib/db/repo";
import { providerFetch, redactSecrets, type RateLimitError } from "@/lib/market";
import type { TokenSocials } from "@/lib/logic/quality";
import {
  linksFromCacheSocials,
  parseDexListPayload,
  parseOrders,
  type ListHit,
  type SocialSources,
} from "@/lib/socials/parse";
import { dueMints, ordersFetchedThisHour, upsertSocial } from "@/lib/socials/store";

const EVERY_MIN = 6;
const LIST_PATHS: [string, ListHit["kind"]][] = [
  ["community-takeovers/latest/v1", "cto"],
  ["token-profiles/latest/v1", "profile"],
  ["token-boosts/latest/v1", "boost"],
  ["token-boosts/top/v1", "boost"],
  ["ads/latest/v1", "ad"],
];
/** Per-mint /orders/v1 cap. List endpoints are extra and cheap. */
const ORDERS_PER_RUN = 12;
const ORDERS_PER_HOUR = 40;

export type SocialsRun = {
  skipped?: string;
  lists: Partial<Record<string, number | string>>;
  listHits: number;
  listApplied: number;
  orderCalls: number;
  orderOk: number;
  hourUsed: number;
  ms: number;
  notes: string[];
};

async function tryLease(db: AppDb): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('socials', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE (pipeline_runs.finished_at IS NOT NULL AND pipeline_runs.started_at <= now() - make_interval(mins => ${EVERY_MIN}))
       OR pipeline_runs.started_at < now() - interval '3 minutes'
    RETURNING route`));
  return rows.length > 0;
}

async function dexJson(db: AppDb, path: string): Promise<{ ok: boolean; body: unknown; error?: string }> {
  try {
    const res = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/${path}`, { timeoutMs: 8_000 });
    if (!res.ok) return { ok: false, body: null, error: `HTTP ${res.status}` };
    return { ok: true, body: await res.json() };
  } catch (error) {
    return { ok: false, body: null, error: redactSecrets(error instanceof Error ? error.message : "error").slice(0, 80) };
  }
}

async function knownMints(db: AppDb, mints: string[]): Promise<Set<string>> {
  if (!mints.length) return new Set();
  const rows = asRows<{ mint: string }>(await db.execute(sql`SELECT mint FROM tokens WHERE mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})`));
  return new Set(rows.map((r) => r.mint));
}

async function cacheLinks(db: AppDb, mint: string) {
  const snap = await readCache<{ socials?: TokenSocials | null }>(db, `dex:${mint}`, 6 * 3_600_000);
  return linksFromCacheSocials(snap?.socials ?? null);
}

async function captureLinks(db: AppDb, mint: string) {
  const rows = asRows<{ fields: unknown }>(await db.execute(sql`SELECT fields FROM capture_snapshots
    WHERE mint = ${mint} AND status = 'complete' AND fields IS NOT NULL
    ORDER BY completed_at DESC NULLS LAST LIMIT 1`));
  const fields = asJson<Record<string, unknown>>(rows[0]?.fields) ?? {};
  return linksFromCacheSocials({
    twitter: typeof fields.twitter === "string" ? fields.twitter : null,
    telegram: typeof fields.telegram === "string" ? fields.telegram : null,
  });
}

export async function fetchOrdersForMint(db: AppDb, mint: string, extra?: { list?: ListHit }): Promise<boolean> {
  const res = await dexJson(db, `orders/v1/solana/${mint}`);
  const cached = await cacheLinks(db, mint);
  const captured = await captureLinks(db, mint);
  const sources: SocialSources = {};
  if (cached.twitterHandle) sources.twitter = "dex_pair";
  else if (captured.twitterHandle) sources.twitter = "capture";
  if (cached.telegram) sources.telegram = "dex_pair";
  else if (captured.telegram) sources.telegram = "capture";
  if (cached.website) sources.website = "dex_pair";
  const list = extra?.list;
  if (list) {
    if (list.twitterHandle) sources.twitter = `dex_${list.kind}`;
    if (list.telegram) sources.telegram = `dex_${list.kind}`;
    if (list.website) sources.website = `dex_${list.kind}`;
    if (list.paid) sources.dex_paid = `dex_${list.kind}`;
    if (list.cto) sources.cto = list.kind === "cto" ? "dex_cto_list" : "dex_profile";
  }
  const parsed = res.ok ? parseOrders(res.body) : { orders: [], boosts: [], dexPaid: false, cto: false, ctoAt: null };
  if (parsed.dexPaid) sources.dex_paid ??= "dex_orders";
  if (parsed.cto) sources.cto = "dex_orders";
  const links = {
    twitterHandle: list?.twitterHandle ?? cached.twitterHandle ?? captured.twitterHandle,
    twitterUrl: list?.twitterUrl ?? cached.twitterUrl ?? captured.twitterUrl,
    telegram: list?.telegram ?? cached.telegram ?? captured.telegram,
    website: list?.website ?? cached.website ?? captured.website,
  };
  await upsertSocial(db, {
    mint,
    ...links,
    dexPaid: parsed.dexPaid || Boolean(list?.paid),
    cto: parsed.cto || Boolean(list?.cto),
    ctoAt: parsed.ctoAt ?? list?.ctoAt ?? null,
    orders: parsed.orders,
    boosts: parsed.boosts,
    sources,
    description: list?.description ?? null,
    fetchedAt: res.ok ? Date.now() : undefined,
  });
  return res.ok;
}

/** One-mint refresh used by the token page when the row is missing or older than 1h. Respects the hourly cap. */
export async function ensureTokenSocials(db: AppDb, mint: string): Promise<void> {
  try {
    const used = await ordersFetchedThisHour(db);
    if (used >= ORDERS_PER_HOUR) return;
    const rows = asRows<{ fetched_at: unknown }>(await db.execute(sql`SELECT fetched_at FROM token_socials WHERE mint = ${mint}`));
    const at = rows[0]?.fetched_at ? new Date(String(rows[0].fetched_at)).getTime() : 0;
    if (at && Date.now() - at < 3_600_000) return;
    await fetchOrdersForMint(db, mint);
  } catch (error) {
    if ((error as RateLimitError)?.name === "RateLimitError") return;
    console.warn("[keel] socials ensure", redactSecrets(error instanceof Error ? error.message : "error"));
  }
}

export async function runSocials(db: AppDb): Promise<SocialsRun> {
  const started = Date.now();
  const run: SocialsRun = { lists: {}, listHits: 0, listApplied: 0, orderCalls: 0, orderOk: 0, hourUsed: 0, ms: 0, notes: [] };
  if (process.env.SOCIALS_DISABLED === "1") {
    run.skipped = "disabled";
    return run;
  }
  if (!(await tryLease(db))) {
    run.skipped = "lease";
    return run;
  }
  try {
    const hits: ListHit[] = [];
    for (const [path, kind] of LIST_PATHS) {
      const res = await dexJson(db, path);
      if (!res.ok) {
        run.lists[path] = res.error ?? "error";
        continue;
      }
      const parsed = parseDexListPayload(res.body, kind);
      run.lists[path] = parsed.length;
      hits.push(...parsed);
    }
    run.listHits = hits.length;
    const byMint = new Map<string, ListHit>();
    for (const h of hits) {
      const cur = byMint.get(h.mint);
      if (!cur) {
        byMint.set(h.mint, { ...h });
        continue;
      }
      cur.cto = cur.cto || h.cto;
      cur.ctoAt ??= h.ctoAt;
      cur.paid = cur.paid || h.paid;
      cur.description ??= h.description;
      cur.twitterHandle ??= h.twitterHandle;
      cur.twitterUrl ??= h.twitterUrl;
      cur.telegram ??= h.telegram;
      cur.website ??= h.website;
    }
    const known = await knownMints(db, [...byMint.keys()]);
    for (const mint of known) {
      const h = byMint.get(mint)!;
      const sources: SocialSources = {};
      if (h.twitterHandle) sources.twitter = `dex_${h.kind}`;
      if (h.telegram) sources.telegram = `dex_${h.kind}`;
      if (h.website) sources.website = `dex_${h.kind}`;
      if (h.paid) sources.dex_paid = `dex_${h.kind}`;
      if (h.cto) sources.cto = h.kind === "cto" ? "dex_cto_list" : "dex_profile";
      await upsertSocial(db, {
        mint,
        twitterHandle: h.twitterHandle,
        twitterUrl: h.twitterUrl,
        telegram: h.telegram,
        website: h.website,
        dexPaid: h.paid,
        cto: h.cto,
        ctoAt: h.ctoAt,
        sources,
        description: h.description,
      });
      run.listApplied += 1;
    }

    const used = await ordersFetchedThisHour(db);
    run.hourUsed = used;
    const slots = Math.max(0, Math.min(ORDERS_PER_RUN, ORDERS_PER_HOUR - used));
    if (slots === 0) {
      run.notes.push(`orders cap (${used}/${ORDERS_PER_HOUR} this hour)`);
    } else {
      const due = await dueMints(db, slots);
      for (const mint of due) {
        run.orderCalls += 1;
        try {
          if (await fetchOrdersForMint(db, mint, { list: byMint.get(mint) })) run.orderOk += 1;
        } catch (error) {
          if ((error as RateLimitError)?.name === "RateLimitError") {
            run.notes.push("dex 429, stopping orders");
            break;
          }
          run.notes.push(redactSecrets(error instanceof Error ? error.message : "error").slice(0, 80));
        }
      }
    }
    run.hourUsed = await ordersFetchedThisHour(db);
    return run;
  } catch (error) {
    run.notes.push(`failed: ${redactSecrets(error instanceof Error ? error.message : "error").slice(0, 160)}`);
    console.warn("[keel] socials", run.notes.at(-1));
    return run;
  } finally {
    run.ms = Date.now() - started;
    await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'socials'`).catch(() => undefined);
  }
}
