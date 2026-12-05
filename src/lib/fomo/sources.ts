/**
 * Data sources behind one interface. Primary: FOMO's own prod-api through the Privy session.
 * Fallbacks (each enabled only if its env key exists): pumpfomo.com API, then fomoapi.io. Both are metered, so every call
 * is checked against a monthly credit budget and nothing here is used for background crawling (only on a cache miss).
 */
import { SOLANA_NETWORK_ID, type FomoClient, type FomoFail } from "@/lib/fomo/client";
import { parseDevCount, parseHolders, parseTape, parseTheses, type Holder, type Page, type TapeItem, type Thesis } from "@/lib/fomo/parse";

export type Fail = FomoFail | "unsupported" | "budget";
export type R<T> = { ok: true; v: T } | { ok: false; reason: Fail };
export type SourceName = "fomo" | "pumpfomo" | "fomoapi";

export interface FomoSource {
  name: SourceName;
  /** True when the source can serve a [after, before] time window directly. */
  windowed: boolean;
  theses(mint: string, o: { after?: number; before?: number; cursor?: string }, deadline: number): Promise<R<Page<Thesis>>>;
  tape(mint: string, o: { cursor?: string }, deadline: number): Promise<R<Page<TapeItem>>>;
  holders(mint: string, deadline: number): Promise<R<{ total: number | null; items: Holder[] }>>;
  devs(mint: string, deadline: number): Promise<R<{ count: number }>>;
}

/** Failures that mean "this source is down for now", so the chain moves on and stops asking it. */
export function isOutage(reason: Fail): boolean {
  return reason !== "unsupported";
}

export function primarySource(client: FomoClient): FomoSource {
  return {
    name: "fomo",
    windowed: true,
    async theses(mint, o, deadline) {
      const windowed = o.after != null && o.before != null;
      const query: Record<string, string | number> = { tokenAddress: mint, networkId: SOLANA_NETWORK_ID, limit: 40, threshold: 0 };
      if (windowed) {
        query.afterTime = o.after as number;
        query.beforeTime = o.before as number;
      }
      if (o.cursor) query.lastId = o.cursor;
      const r = await client.get(windowed ? "/feed/token/sortedThesis" : "/feed/token/thesis", query, deadline);
      return r.ok ? { ok: true, v: parseTheses(r.json) } : { ok: false, reason: r.reason };
    },
    async tape(mint, o, deadline) {
      const query: Record<string, string | number | boolean> = { tokenAddress: mint, networkId: SOLANA_NETWORK_ID, excludeThesis: true, threshold: 0, limit: 40 };
      if (o.cursor) query.lastId = o.cursor;
      const r = await client.get("/feed/token", query, deadline);
      return r.ok ? { ok: true, v: parseTape(r.json) } : { ok: false, reason: r.reason };
    },
    async holders(mint, deadline) {
      const r = await client.get("/hodlers/top", { tokens: JSON.stringify([{ address: mint, networkId: SOLANA_NETWORK_ID }]) }, deadline);
      return r.ok ? { ok: true, v: parseHolders(r.json) } : { ok: false, reason: r.reason };
    },
    async devs(mint, deadline) {
      const r = await client.get("/hodlers/devs", { tokenAddress: mint, networkId: SOLANA_NETWORK_ID }, deadline);
      return r.ok ? { ok: true, v: { count: parseDevCount(r.json) } } : { ok: false, reason: r.reason };
    },
  };
}

export type Usage = {
  /** Credits already spent this month (UTC month). */
  spent(source: SourceName): Promise<number>;
  add(source: SourceName, credits: number): Promise<void>;
};

type KeyedConfig = {
  name: "pumpfomo" | "fomoapi";
  base: string;
  key: string;
  gapMs: number;
  /** Stay under the free tier with headroom. */
  monthlyBudget: number;
  /** Credits assumed per call when the response has no x-credits-cost header. */
  estimate: (kind: "theses" | "tape" | "holders" | "devs") => number;
  maxCallsPerBuild: number;
};

class KeyedHttp {
  private chain: Promise<unknown> = Promise.resolve();
  calls = 0;
  constructor(
    private readonly cfg: KeyedConfig,
    private readonly usage: Usage,
    private readonly fetchImpl: typeof fetch,
  ) {}

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.chain.then(job, job);
    this.chain = next.then(
      () => new Promise((r) => setTimeout(r, this.cfg.gapMs)),
      () => new Promise((r) => setTimeout(r, this.cfg.gapMs)),
    );
    return next;
  }

  async get(path: string, query: Record<string, string | number>, kind: "theses" | "tape" | "holders" | "devs", deadline: number): Promise<R<unknown>> {
    if (this.calls >= this.cfg.maxCallsPerBuild) return { ok: false, reason: "budget" };
    const est = this.cfg.estimate(kind);
    let spent = 0;
    try {
      spent = await this.usage.spent(this.cfg.name);
    } catch {
      return { ok: false, reason: "budget" };
    }
    if (spent + est > this.cfg.monthlyBudget) return { ok: false, reason: "budget" };
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
    return this.enqueue(async () => {
      const left = deadline - Date.now();
      if (left < 500) return { ok: false, reason: "timeout" } as R<unknown>;
      this.calls += 1;
      try {
        const response = await this.fetchImpl(`${this.cfg.base}${path}${qs ? `?${qs}` : ""}`, {
          headers: { authorization: `Bearer ${this.cfg.key}`, accept: "application/json" },
          signal: AbortSignal.timeout(Math.min(9_000, left)),
        });
        const cost = Number(response.headers.get("x-credits-cost"));
        const text = await response.text();
        if (response.status === 401 || response.status === 403) return { ok: false, reason: "unauthorized" };
        if (response.status === 402) return { ok: false, reason: "budget" };
        if (response.status === 429) return { ok: false, reason: "rate_limited" };
        if (response.status === 404) return { ok: false, reason: "unsupported" };
        if (!response.ok) return { ok: false, reason: "http_error" };
        await this.usage.add(this.cfg.name, Number.isFinite(cost) && cost > 0 ? cost : est).catch(() => undefined);
        try {
          return { ok: true, v: JSON.parse(text) as unknown };
        } catch {
          return { ok: false, reason: "bad_json" };
        }
      } catch (error) {
        console.warn(`[keel] fomo fallback ${this.cfg.name} error ${error instanceof Error ? error.message.slice(0, 80).replace(/[A-Za-z0-9_-]{20,}/g, "[redacted]") : "error"}`);
        return { ok: false, reason: "timeout" };
      }
    });
  }
}

/**
 * pumpfomo.com: GET https://api.pumpfomo.com/v1/fomo/tokens/solana/{mint}/{theses|trades|holders|devs}, Authorization: Bearer $PUMPFOMO_API_KEY.
 * theses/trades are 100 a page, newest first, cursor = id of the last item. No time-window feed (filtered here instead).
 * Free: 2,500 credits per 30 days, 2 req/s. Budget here is 2,000 so a bad month cannot run it dry.
 */
export function pumpfomoSource(env: NodeJS.ProcessEnv, usage: Usage, fetchImpl: typeof fetch = fetch): FomoSource | null {
  const key = env.PUMPFOMO_API_KEY?.trim();
  if (!key) return null;
  const http = new KeyedHttp(
    { name: "pumpfomo", base: "https://api.pumpfomo.com", key, gapMs: 550, monthlyBudget: 2_000, estimate: () => 4, maxCallsPerBuild: 8 },
    usage,
    fetchImpl,
  );
  const root = (mint: string, leaf: string) => `/v1/fomo/tokens/solana/${encodeURIComponent(mint)}/${leaf}`;
  return {
    name: "pumpfomo",
    windowed: false,
    async theses(mint, o, deadline) {
      const r = await http.get(root(mint, "theses"), o.cursor ? { cursor: o.cursor } : {}, "theses", deadline);
      return r.ok ? { ok: true, v: parseTheses(r.v) } : r;
    },
    async tape(mint, o, deadline) {
      const r = await http.get(root(mint, "trades"), o.cursor ? { cursor: o.cursor } : {}, "tape", deadline);
      return r.ok ? { ok: true, v: parseTape(r.v) } : r;
    },
    async holders(mint, deadline) {
      const r = await http.get(root(mint, "holders"), {}, "holders", deadline);
      return r.ok ? { ok: true, v: parseHolders(r.v) } : r;
    },
    async devs(mint, deadline) {
      const r = await http.get(root(mint, "devs"), {}, "devs", deadline);
      return r.ok ? { ok: true, v: { count: parseDevCount(r.v) } } : r;
    },
  };
}

/**
 * fomoapi.io: GET https://api.fomoapi.io/v2/thesis/token/{mint}?network=1399811149&threshold=0&pages=1&limit=100&sort=recent,
 * GET /token/{mint}/holders?network=1399811149&limit=100, GET /v2/token/{mint}/devs. Bearer $FOMOAPI_KEY. No token trade tape (unsupported).
 * Free: 250,000 credits/month, 20 req/min. A thesis page is 1,250 credits (about 200 pages a month), so budget is 200,000
 * and at most 2 calls per panel build. Response shapes come from its llms.txt/OpenAPI notes and are parsed defensively (not live-verified).
 */
export function fomoapiSource(env: NodeJS.ProcessEnv, usage: Usage, fetchImpl: typeof fetch = fetch): FomoSource | null {
  const key = env.FOMOAPI_KEY?.trim();
  if (!key) return null;
  const http = new KeyedHttp(
    {
      name: "fomoapi",
      base: "https://api.fomoapi.io",
      key,
      gapMs: 3_100,
      monthlyBudget: 200_000,
      estimate: (kind) => (kind === "theses" ? 1_250 : 250),
      maxCallsPerBuild: 2,
    },
    usage,
    fetchImpl,
  );
  return {
    name: "fomoapi",
    windowed: false,
    async theses(mint, o, deadline) {
      if (o.cursor) return { ok: false, reason: "unsupported" };
      const r = await http.get(`/v2/thesis/token/${encodeURIComponent(mint)}`, { network: SOLANA_NETWORK_ID, threshold: 0, pages: 1, limit: 100, sort: "recent" }, "theses", deadline);
      if (!r.ok) return r;
      const page = parseTheses(r.v);
      page.items.sort((a, b) => (a.at < b.at ? 1 : -1));
      return { ok: true, v: { ...page, hasNext: false } };
    },
    async tape() {
      return { ok: false, reason: "unsupported" };
    },
    async holders(mint, deadline) {
      const r = await http.get(`/token/${encodeURIComponent(mint)}/holders`, { network: SOLANA_NETWORK_ID, limit: 100 }, "holders", deadline);
      return r.ok ? { ok: true, v: parseHolders(r.v) } : r;
    },
    async devs(mint, deadline) {
      const r = await http.get(`/v2/token/${encodeURIComponent(mint)}/devs`, { network: SOLANA_NETWORK_ID }, "devs", deadline);
      return r.ok ? { ok: true, v: { count: parseDevCount(r.v) } } : r;
    },
  };
}
