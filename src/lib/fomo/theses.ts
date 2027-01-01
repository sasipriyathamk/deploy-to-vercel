/** FOMO thesis log for one token: author handle, text, mcap at creation, likes, time. No PnL, positions, holders or tape. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";

type Db = Pick<AppDb, "execute">;
import { asDate, asJson, asRows } from "@/lib/db/rows";
import { fomoGet, SOLANA_NETWORK_ID, type FomoFail } from "@/lib/fomo/client";

export type Thesis = { id: string; handle: string; text: string; mcap: number | null; likes: number; at: number };
export type ThesisLog = {
  v: 2;
  fetchedAt: number;
  /** Total theses FOMO reports for the token. */
  total: number | null;
  items: Thesis[];
  /** Theses fetched in the 6h before the lock (null when not locked); true when more existed than fetched. */
  preLock: { fetched: number; more: boolean } | null;
};
export type ThesisResult =
  | { ok: true; log: ThesisLog; stale: boolean; cached: boolean }
  | { ok: false; reason: FomoFail | "not_found" };

export const THESIS_TTL_MS = 10 * 60_000;
const STALE_MAX_MS = 12 * 3600_000;
const KEEP = 90;
const MIN = 60_000;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === "string" && v ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function cleanText(text: string, max = 400): string {
  const t = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function parseTheses(payload: unknown): { items: Thesis[]; hasNext: boolean; count: number | null } {
  const root = rec(payload);
  const box = rec(root.responseObject ?? root.data ?? root);
  const raw = Array.isArray(box.items) ? box.items : [];
  const items: Thesis[] = [];
  for (const entry of raw) {
    const item = rec(entry);
    const comment = rec(item.comment);
    const atIso = str(item.createdAt) || str(comment.createdAt);
    const at = Date.parse(atIso);
    const text = cleanText(typeof item.comment === "string" ? item.comment : str(comment.comment) || str(item.text));
    if (!Number.isFinite(at) || !text) continue;
    items.push({
      id: str(item.id) || str(comment.id) || `${at}-${text.slice(0, 12)}`,
      handle: str(item.userHandle) || str(item.displayName) || "unknown",
      text,
      mcap: numOrNull(comment.marketCapAtCreation) ?? numOrNull(item.marketCapAtCreation),
      likes: numOrNull(comment.numLikes ?? item.numLikes) ?? 0,
      at,
    });
  }
  return { items, hasNext: box.hasNextPage === true, count: numOrNull(box.count) ?? numOrNull(box.total) };
}

const cacheKey = (mint: string) => `thesis2:${mint}`;

export async function readCache(db: Db, mint: string): Promise<ThesisLog | null> {
  const row = asRows<Record<string, unknown>>(await db.execute(sql`SELECT body, fetched_at FROM fomo_cache WHERE mint = ${cacheKey(mint)}`))[0];
  const body = asJson<ThesisLog>(row?.body);
  const at = asDate(row?.fetched_at)?.getTime();
  return body && body.v === 2 && at ? { ...body, fetchedAt: at } : null;
}

async function writeCache(db: Db, mint: string, log: ThesisLog): Promise<void> {
  await db.execute(sql`INSERT INTO fomo_cache (mint, body, fetched_at) VALUES (${cacheKey(mint)}, ${JSON.stringify(log)}::jsonb, now())
    ON CONFLICT (mint) DO UPDATE SET body = EXCLUDED.body, fetched_at = EXCLUDED.fetched_at`);
}

const inflight = new Map<string, Promise<ThesisResult>>();

async function fetchLog(db:Db,mint: string, lockAt: number | null): Promise<{ ok: true; log: ThesisLog } | { ok: false; reason: FomoFail }> {
  const deadline = Date.now() + 22_000;
  const base = { tokenAddress: mint, networkId: SOLANA_NETWORK_ID, limit: 40, threshold: 0 };
  const newest = await fomoGet(db,"/feed/token/thesis", base, deadline);
  if (!newest.ok) return newest;
  const first = parseTheses(newest.json);
  const all = new Map<string, Thesis>(first.items.map((t) => [t.id, t]));
  let preLock: ThesisLog["preLock"] = null;
  if (lockAt != null) {
    // Around the lock: the 6h before it (the early voices) and the 2h after it. Both windows are best effort.
    const pre = await fomoGet(db,"/feed/token/sortedThesis", { ...base, afterTime: lockAt - 360 * MIN, beforeTime: lockAt }, deadline);
    if (pre.ok) {
      const p = parseTheses(pre.json);
      for (const t of p.items) all.set(t.id, t);
      preLock = { fetched: p.items.length, more: p.hasNext };
    }
    const post = await fomoGet(db,"/feed/token/sortedThesis", { ...base, afterTime: lockAt, beforeTime: lockAt + 120 * MIN }, deadline);
    if (post.ok) for (const t of parseTheses(post.json).items) all.set(t.id, t);
  }
  const items = [...all.values()].sort((a, b) => b.at - a.at);
  // Keep the newest ones plus every pre-lock one, so the early voices are never trimmed away.
  const early = lockAt == null ? [] : items.filter((t) => t.at <= lockAt);
  const rest = items.filter((t) => lockAt == null || t.at > lockAt).slice(0, KEEP - Math.min(early.length, 40));
  const kept = [...rest, ...early.slice(0, 40)].sort((a, b) => b.at - a.at);
  return { ok: true, log: { v: 2, fetchedAt: Date.now(), total: first.count, items: kept, preLock } };
}

/** Cached 10 min in fomo_cache (key thesis2:<mint>); served stale (up to 12h) when FOMO fails. Never throws. */
export function loadThesisLog(db: Db, mint: string, lockAt: number | null, force = false): Promise<ThesisResult> {
  const existing = inflight.get(mint);
  if (existing) return existing;
  const p = (async (): Promise<ThesisResult> => {
    const cached = await readCache(db, mint).catch(() => null);
    if (cached && !force && Date.now() - cached.fetchedAt < THESIS_TTL_MS) return { ok: true, log: cached, stale: false, cached: true };
    if(process.env.FOMO_COLLECTION_ENABLED==="1")return cached?{ok:true,log:cached,stale:Date.now()-cached.fetchedAt>=THESIS_TTL_MS,cached:true}:{ok:false,reason:"queue_only"};
    const fresh = await fetchLog(db,mint, lockAt).catch(() => ({ ok: false as const, reason: "http_error" as FomoFail }));
    if (fresh.ok) {
      await writeCache(db, mint, fresh.log).catch(() => undefined);
      return { ok: true, log: fresh.log, stale: false, cached: false };
    }
    if (cached && Date.now() - cached.fetchedAt < STALE_MAX_MS) return { ok: true, log: cached, stale: true, cached: true };
    return { ok: false, reason: fresh.reason };
  })().finally(() => inflight.delete(mint));
  inflight.set(mint, p);
  return p;
}

/** One newest-page read for the automatic research queue. No sorted windows, paid calls or AI.
 * Preserve the manual cache's prior items and pre-lock window metadata.
 */
export async function refreshResearchTheses(db: Db, mint: string,deadline=Date.now()+15_000): Promise<ThesisResult> {
  const previous = await readCache(db,mint);
  if(previous && Date.now()-previous.fetchedAt<5*MIN) return {ok:true,log:previous,stale:false,cached:true};
  const result=await fomoGet(db,"/feed/token/thesis",{tokenAddress:mint,networkId:SOLANA_NETWORK_ID,limit:40,threshold:0},deadline,"scheduled");
  if(!result.ok)return result;
  const root=rec(result.json), box=rec(root.responseObject??root.data??root);
  if(!Array.isArray(box.items))return {ok:false,reason:"bad_json"};
  const parsed=parseTheses(result.json);
  if(box.items.length>0&&!parsed.items.length)return {ok:false,reason:"bad_json"};
  const items=[...new Map([...(previous?.items??[]),...parsed.items].map(t=>[t.id,t])).values()]
    .filter(t=>t.at<=Date.now()).sort((a,b)=>b.at-a.at).slice(0,KEEP);
  const log:ThesisLog={v:2,fetchedAt:Date.now(),total:parsed.count,items,preLock:previous?.preLock??null};
  await writeCache(db,mint,log);
  return {ok:true,log,stale:false,cached:false};
}
