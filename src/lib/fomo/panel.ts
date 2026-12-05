/**
 * Builds the FOMO panel for one token: theses around the lock, FOMO buy/sell tape, top holders. Display only.
 * Fails soft: every section carries its own failure and the whole thing never throws.
 * Results are cached ~10 min in Neon; fetching happens only on a token-page view of a locked / Intel token.
 */
import type { AppDb } from "@/lib/db/index";
import { FomoClient } from "@/lib/fomo/client";
import type { Holder, Page, TapeItem, Thesis } from "@/lib/fomo/parse";
import { fomoapiSource, isOutage, primarySource, pumpfomoSource, type Fail, type FomoSource, type R, type SourceName, type Usage } from "@/lib/fomo/sources";
import { dbUsage, loadAnchor, readCache, readRotated, recordSnapshot, writeCache, writeRotated, type Anchor, type SnapshotRow } from "@/lib/fomo/store";

export const PANEL_TTL_MS = 10 * 60_000;
const STALE_MAX_MS = 12 * 3600_000;
const MIN = 60_000;
const WINDOW_BEFORE_MS = 30 * MIN;
const WINDOW_AFTER_MS = 120 * MIN;
const PRE_LOCK_MS = 12 * 3600_000;
const SHOW_WINDOW = 60;
const SHOW_NEWEST = 20;
const SHOW_TAPE = 15;

export type ThesisView = Thesis & { rel: "before" | "after" | null };
export type FomoPanel = {
  v: 1;
  mint: string;
  fetchedAt: number;
  /** Which sources actually answered (primary first). Shown in the footer. */
  sources: SourceName[];
  stale: boolean;
  status: "ok" | "partial" | "unavailable" | "not_eligible";
  failures: Record<string, string>;
  anchor: { kind: "lock" | "intel" | null; at: number | null };
  totalTheses: number | null;
  window: { items: ThesisView[]; fetched: number; capped: boolean; afterMs: number; beforeMs: number } | null;
  newest: ThesisView[];
  tape: { items: TapeItem[]; buyUsd: number; sellUsd: number; fetched: number } | null;
  holders: { total: number | null; top: Holder[]; top10Usd: number; top1Share: number | null; top10PctOfMcap: number | null } | null;
  devs: number | null;
};

type Ctx = {
  sources: FomoSource[];
  tripped: Set<SourceName>;
  used: Set<SourceName>;
  deadline: number;
  memo: Map<string, R<Page<Thesis>>>;
  firstFail: Fail | null;
};

// Remember an auth/block outage of the primary for a few minutes so a down FOMO does not cost every view a timeout.
let primaryDownUntil = 0;
let shared: { client: FomoClient; key: string } | null = null;
const inflight = new Map<string, Promise<FomoPanel>>();

async function step<T>(ctx: Ctx, run: (s: FomoSource) => Promise<R<T>>, only?: FomoSource): Promise<{ ok: true; v: T; src: FomoSource } | { ok: false; reason: Fail }> {
  let reason: Fail = "unsupported";
  for (const s of only ? [only] : ctx.sources) {
    if (ctx.tripped.has(s.name)) continue;
    const r = await run(s);
    if (r.ok) {
      ctx.used.add(s.name);
      return { ok: true, v: r.v, src: s };
    }
    if (reason === "unsupported") reason = r.reason;
    if (isOutage(r.reason)) {
      ctx.tripped.add(s.name);
      if (s.name === "fomo" && (r.reason === "auth" || r.reason === "unauthorized" || r.reason === "blocked" || r.reason === "missing_env")) primaryDownUntil = Date.now() + 5 * MIN;
      ctx.firstFail ??= r.reason;
    }
  }
  return { ok: false, reason: ctx.firstFail && reason !== "unsupported" ? reason : reason };
}

type Collected = { items: Thesis[]; count: number | null; src: FomoSource; capped: boolean; unresolved: [number, number][] };

/**
 * Theses in [after, before].
 * Windowed source (FOMO prod-api sortedThesis): that feed is ordered by LIKES, returns at most 40 and ignores lastId, so a busy
 * window is split in time (at the cut points first, then halves) within a call budget. Intervals still full at the end are "unresolved".
 * Other sources page newest-first until the window start is reached.
 */
async function collect(ctx: Ctx, mint: string, after: number, before: number, maxCalls: number, cuts: number[] = []): Promise<{ ok: true; v: Collected } | { ok: false; reason: Fail }> {
  const fetchPage = (s: FomoSource, cursor?: string): Promise<R<Page<Thesis>>> => {
    if (s.windowed) return s.theses(mint, { after, before }, ctx.deadline);
    const key = `${s.name}|${cursor ?? ""}`;
    const hit = ctx.memo.get(key);
    if (hit) return Promise.resolve(hit);
    return s.theses(mint, { cursor }, ctx.deadline).then((r) => {
      if (r.ok) ctx.memo.set(key, r);
      return r;
    });
  };
  const first = await step(ctx, (s) => fetchPage(s));
  if (!first.ok) return first;
  const src = first.src;
  const all: Thesis[] = [...first.v.items];
  const count = first.v.count;
  const unresolved: [number, number][] = [];
  let capped = false;
  if (src.windowed) {
    const edges = [after, ...cuts.filter((c) => c > after && c < before), before];
    const queue: [number, number][] = [];
    if (first.v.hasNext) for (let i = 0; i + 1 < edges.length; i += 1) queue.push([i === 0 ? edges[i] : edges[i] + 1, edges[i + 1]]);
    let calls = 1;
    while (queue.length) {
      const [a, b] = queue.shift() as [number, number];
      if (calls >= maxCalls) {
        unresolved.push([a, b]);
        continue;
      }
      const r = await step(ctx, (s) => s.theses(mint, { after: a, before: b }, ctx.deadline), src);
      calls += 1;
      if (!r.ok) {
        unresolved.push([a, b]);
        continue;
      }
      all.push(...r.v.items);
      if (r.v.hasNext) {
        if (b - a > 60_000) {
          const mid = Math.floor((a + b) / 2);
          queue.push([a, mid], [mid + 1, b]);
        } else unresolved.push([a, b]);
      }
    }
    capped = unresolved.length > 0;
  } else {
    let page = first.v;
    for (let n = 1; n < 3 && page.hasNext && page.lastId; n += 1) {
      const oldest = Math.min(...page.items.map((t) => Date.parse(t.at)));
      if (oldest <= after) break;
      const next = await step(ctx, (s) => fetchPage(s, page.lastId ?? undefined), src);
      if (!next.ok) break;
      page = next.v;
      all.push(...page.items);
    }
    const times = all.map((t) => Date.parse(t.at));
    const covFrom = !page.hasNext ? after : times.length ? Math.min(...times) : after;
    if (page.hasNext && covFrom > after) {
      capped = true;
      unresolved.push([after, Math.min(covFrom, before)]);
    }
  }
  const seen = new Set<string>();
  const inWindow = all
    .filter((t) => {
      const ms = Date.parse(t.at);
      if (ms < after || ms > before || seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    })
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  return { ok: true, v: { items: inWindow, count, src, capped, unresolved } };
}

const distinct = (items: Thesis[]) => new Set(items.map((t) => t.handle.toLowerCase())).size;
const rel = (t: Thesis, lockAt: number | null): ThesisView => ({ ...t, rel: lockAt == null ? null : Date.parse(t.at) <= lockAt ? "before" : "after" });

export type BuildDeps = {
  sources: FomoSource[];
  anchor: Anchor;
  now?: number;
  budgetMs?: number;
  snapshot?: (row: SnapshotRow) => Promise<unknown>;
};

/** Pure-ish build (no DB). Exported for tests. */
export async function buildPanel(mint: string, deps: BuildDeps): Promise<FomoPanel> {
  const now = deps.now ?? Date.now();
  const ctx: Ctx = {
    sources: deps.sources,
    tripped: new Set(),
    used: new Set(),
    deadline: Date.now() + (deps.budgetMs ?? 22_000),
    memo: new Map(),
    firstFail: null,
  };
  const { anchor } = deps;
  const lockAt = anchor.at;
  const failures: Record<string, string> = {};
  const panel: FomoPanel = {
    v: 1, mint, fetchedAt: now, sources: [], stale: false, status: "ok", failures,
    anchor: { kind: anchor.kind, at: lockAt }, totalTheses: null, window: null, newest: [], tape: null, holders: null, devs: null,
  };

  let windowRes: Collected | null = null;
  let preRes: Collected | null = null;
  if (lockAt != null) {
    const after = lockAt - WINDOW_BEFORE_MS;
    const before = lockAt + WINDOW_AFTER_MS;
    const w = await collect(ctx, mint, after, before, 7, [lockAt, lockAt + 30 * MIN]);
    if (w.ok) {
      windowRes = w.v;
      panel.window = { items: w.v.items.slice(0, SHOW_WINDOW).map((t) => rel(t, lockAt)), fetched: w.v.items.length, capped: w.v.capped || w.v.items.length > SHOW_WINDOW, afterMs: after, beforeMs: before };
      panel.totalTheses = w.v.count;
    } else failures.window = w.reason;
    if (anchor.kind === "lock") {
      const p = await collect(ctx, mint, lockAt - PRE_LOCK_MS, lockAt, 4, []);
      if (p.ok) preRes = p.v;
      else failures.preLock = p.reason;
    }
  }

  // Newest theses: one page when a lock window exists, up to three (lastId paging) otherwise.
  {
    const first = await step(ctx, (s) => s.theses(mint, {}, ctx.deadline));
    if (first.ok) {
      let page = first.v;
      const all = [...page.items];
      panel.totalTheses = page.count ?? panel.totalTheses;
      const maxPages = lockAt != null ? 1 : 3;
      for (let n = 1; n < maxPages && page.hasNext && page.lastId; n += 1) {
        const next = await step(ctx, (s) => s.theses(mint, { cursor: page.lastId ?? undefined }, ctx.deadline), first.src);
        if (!next.ok) break;
        page = next.v;
        all.push(...page.items);
      }
      all.sort((a, b) => (a.at < b.at ? 1 : -1));
      panel.newest = all.slice(0, SHOW_NEWEST).map((t) => rel(t, lockAt));
    } else failures.newest = first.reason;
  }

  // Tape: newest first, paged until it reaches the lock (max 3 pages).
  let tapeAll: TapeItem[] | null = null;
  let tapeComplete = false;
  {
    const first = await step(ctx, (s) => s.tape(mint, {}, ctx.deadline));
    if (first.ok) {
      let page = first.v;
      const all = [...page.items];
      for (let n = 1; n < 3 && page.hasNext && page.lastId; n += 1) {
        const oldest = Math.min(...page.items.map((t) => Date.parse(t.at)));
        if (lockAt == null || oldest <= lockAt) break;
        const next = await step(ctx, (s) => s.tape(mint, { cursor: page.lastId ?? undefined }, ctx.deadline), first.src);
        if (!next.ok) break;
        page = next.v;
        all.push(...page.items);
      }
      tapeAll = all;
      const oldestAt = all.length ? Math.min(...all.map((t) => Date.parse(t.at))) : Infinity;
      tapeComplete = !page.hasNext || (lockAt != null && oldestAt <= lockAt);
      all.sort((a, b) => (a.at < b.at ? 1 : -1));
      const buyUsd = all.filter((t) => t.side === "buy").reduce((n, t) => n + t.usd, 0);
      const sellUsd = all.filter((t) => t.side === "sell").reduce((n, t) => n + t.usd, 0);
      panel.tape = { items: all.slice(0, SHOW_TAPE), buyUsd, sellUsd, fetched: all.length };
    } else if (first.reason !== "unsupported") failures.tape = first.reason;
    else failures.tape = "unsupported";
  }

  const mcap = anchor.mcapNow ?? tapeAll?.[0]?.mcap ?? null;
  {
    const h = await step(ctx, (s) => s.holders(mint, ctx.deadline));
    if (h.ok) {
      const top = h.v.items.slice(0, 10);
      const top10Usd = top.reduce((n, x) => n + x.valueUsd, 0);
      panel.holders = {
        total: h.v.total,
        top,
        top10Usd,
        top1Share: top10Usd > 0 && top[0] ? top[0].valueUsd / top10Usd : null,
        top10PctOfMcap: mcap && mcap > 0 && top10Usd > 0 ? (top10Usd / mcap) * 100 : null,
      };
    } else failures.holders = h.reason;
  }
  {
    const d = await step(ctx, (s) => s.devs(mint, ctx.deadline));
    if (d.ok) panel.devs = d.v.count;
    else if (d.reason !== "unsupported") failures.devs = d.reason;
  }

  panel.sources = deps.sources.map((s) => s.name).filter((n) => ctx.used.has(n));
  const sections = [panel.window ?? (lockAt == null ? true : null), panel.newest.length || !failures.newest ? true : null, panel.tape, panel.holders];
  const okCount = sections.filter(Boolean).length;
  panel.status = ctx.used.size === 0 ? "unavailable" : Object.keys(failures).filter((k) => failures[k] !== "unsupported").length ? "partial" : okCount === sections.length ? "ok" : "partial";

  // Shadow snapshot for later backtesting. Never read by confidence, locks or alerts.
  if (anchor.kind === "lock" && lockAt != null && deps.snapshot && ctx.used.size > 0) {
    const t30 = lockAt + 30 * MIN;
    const pastWindow = now >= t30;
    const post = windowRes?.items.filter((t) => Date.parse(t.at) > lockAt && Date.parse(t.at) <= t30) ?? [];
    const postExact = windowRes ? !windowRes.unresolved.some(([a, b]) => a <= t30 && b > lockAt) : false;
    const pre = preRes?.items.filter((t) => Date.parse(t.at) <= lockAt) ?? [];
    const tape30 = tapeAll?.filter((t) => Date.parse(t.at) > lockAt && Date.parse(t.at) <= t30) ?? [];
    const tapeCovers = tapeAll != null && tapeComplete && pastWindow;
    const buy = tape30.filter((t) => t.side === "buy").reduce((n, t) => n + t.usd, 0);
    const sell = tape30.filter((t) => t.side === "sell").reduce((n, t) => n + t.usd, 0);
    const tapeUsable = tapeAll != null && tapeComplete;
    await Promise.resolve(
      deps.snapshot({
        mint, lockAt, minsAfterLock: Math.round((now - lockAt) / MIN),
        preLockTheses: preRes ? pre.length : null,
        preLockAuthors: preRes ? distinct(pre) : null,
        preLockCapped: preRes ? preRes.capped : true,
        post30Theses: windowRes ? post.length : null,
        post30Authors: windowRes ? distinct(post) : null,
        post30Capped: windowRes ? !(postExact && pastWindow) : true,
        totalTheses: panel.totalTheses,
        tapeBuyUsd30m: tapeUsable ? buy : null,
        tapeSellUsd30m: tapeUsable ? sell : null,
        tapeNetUsd30m: tapeUsable ? buy - sell : null,
        tapeCovers30m: tapeCovers,
        holdersTotal: panel.holders?.total ?? null,
        top10ValueUsd: panel.holders ? panel.holders.top10Usd : null,
        top1ShareOfTop10: panel.holders?.top1Share ?? null,
        top10PctOfMcap: panel.holders?.top10PctOfMcap ?? null,
        raw: { sources: panel.sources, windowFetched: windowRes?.items.length ?? null, preFetched: preRes?.items.length ?? null, tapeFetched: tapeAll?.length ?? null },
      }),
    ).catch((error: unknown) => console.warn(`[keel] fomo snapshot not stored ${error instanceof Error ? error.message.slice(0, 100) : "error"}`));
  }
  return panel;
}

function getClient(db: AppDb, env: NodeJS.ProcessEnv): FomoClient | null {
  const envToken = env.FOMO_PRIVY_REFRESH_TOKEN?.trim();
  if (!envToken) return null;
  if (shared && shared.key === envToken) return shared.client;
  const client = new FomoClient({
    refreshSource: async () => {
      try {
        return (await readRotated(db, envToken)) ?? envToken;
      } catch {
        return envToken;
      }
    },
    onRotate: (next) => writeRotated(db, envToken, next),
  });
  shared = { client, key: envToken };
  return client;
}

export function sourcesFromEnv(db: AppDb, env: NodeJS.ProcessEnv = process.env): FomoSource[] {
  const usage: Usage = dbUsage(db);
  const list: FomoSource[] = [];
  const client = getClient(db, env);
  const fallbacks = [pumpfomoSource(env, usage), fomoapiSource(env, usage)].filter((s): s is FomoSource => s != null);
  if (client && !(Date.now() < primaryDownUntil && fallbacks.length)) list.push(primarySource(client));
  list.push(...fallbacks);
  return list;
}

/** Entry point for the API route. Cache first; one build per mint at a time; stale copy on failure. */
export async function loadFomoPanel(db: AppDb, mint: string, opts: { force?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<FomoPanel> {
  const cached = await readCache<FomoPanel>(db, mint).catch(() => null);
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached && age < PANEL_TTL_MS && !opts.force && cached.body.status !== "unavailable") return cached.body;
  const running = inflight.get(mint);
  if (running) return running;
  const job = (async (): Promise<FomoPanel> => {
    const anchor = await loadAnchor(db, mint);
    if (anchor.kind == null) {
      return { v: 1, mint, fetchedAt: Date.now(), sources: [], stale: false, status: "not_eligible", failures: {}, anchor: { kind: null, at: null }, totalTheses: null, window: null, newest: [], tape: null, holders: null, devs: null };
    }
    const sources = sourcesFromEnv(db, opts.env ?? process.env);
    let panel: FomoPanel;
    try {
      panel = await buildPanel(mint, { sources, anchor, snapshot: (row) => recordSnapshot(db, row) });
    } catch (error) {
      console.warn(`[keel] fomo panel build failed ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
      panel = { v: 1, mint, fetchedAt: Date.now(), sources: [], stale: false, status: "unavailable", failures: { build: "error" }, anchor: { kind: anchor.kind, at: anchor.at }, totalTheses: null, window: null, newest: [], tape: null, holders: null, devs: null };
    }
    if (panel.status === "unavailable") {
      if (cached && age < STALE_MAX_MS) return { ...cached.body, stale: true };
      return panel;
    }
    await writeCache(db, mint, panel).catch((error: unknown) => console.warn(`[keel] fomo cache write failed ${error instanceof Error ? error.message.slice(0, 80) : "error"}`));
    return panel;
  })().finally(() => inflight.delete(mint));
  inflight.set(mint, job);
  return job;
}
