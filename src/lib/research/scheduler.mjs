import { scanRunners } from "./runner.mjs";
import { watch } from "./memory.mjs";
import { providers } from "../providers.mjs";
import { researchGate as gate } from "../rules.mjs";
import { createResearchRunner } from "./portfolios.mjs";
import { createObserver } from "./observations.mjs";
import { createJupiterQuotes } from "./jupiter-quote.mjs";
import { expireWaiting, queueRejections, settleDelayed } from "./delayed.mjs";
import { guardedResearch } from "./runtime.mjs";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

async function dexReference(signal, now) {
  const observed = now();
  const res = await fetch("https://api.dexscreener.com/tokens/v1/solana/" + SOL, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
    cache: "no-store",
  });
  if (!res.ok || Number(res.headers.get("age")) > 10) return {};
  const pair = (await res.json())
    .filter(
      (p) =>
        p.chainId === "solana" &&
        p.baseToken?.address === SOL &&
        p.quoteToken?.address === USDC &&
        Number(p.priceUsd) > 0 &&
        p.liquidity?.usd > 0,
    )
    .sort((a, b) => b.liquidity.usd - a.liquidity.usd)[0];
  const age = Number(res.headers.get("age") ?? 0);
  if (!Number.isFinite(age) || age < 0) return {};
  return { solUsdMicros: Math.round(Number(pair?.priceUsd) * 1e6), solObservedAt: observed - Math.ceil(age * 1000) };
}

export async function solReference(signal, now) {
  const dex = await dexReference(signal, now).catch(() => ({}));
  signal.throwIfAborted();
  if (Number.isSafeInteger(dex.solUsdMicros) && dex.solUsdMicros > 0 && now() - dex.solObservedAt <= 8000)
    return { ...dex, solSource: "dexscreener" };
  try {
    const res = await fetch("https://api.exchange.coinbase.com/products/SOL-USD/ticker", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1800)]), cache: "no-store",
    });
    if (!res.ok) return { solError: "ticker_http_" + res.status };
    const { price, time } = await res.json();
    const micros = Math.round(Number(price) * 1e6), observed = Date.parse(time);
    const age = now() - observed;
    if (!Number.isSafeInteger(micros) || micros <= 0) return { solError: "ticker_price" };
    if (!Number.isFinite(age) || age < 0 || age > 8000) return { solError: "ticker_stale" };
    return { solUsdMicros: micros, solObservedAt: observed, solSource: "coinbase" };
  } catch {
    signal.throwIfAborted();
    return { solError: "ticker_unavailable" };
  }
}

function observer({ signal, metrics, now, decimals }) {
  const quote = createJupiterQuotes({
    now,
    shortFirstBackoff: true,
    fetchImpl: async (url, opts) => {
      const r = await fetch(url, { ...opts, signal: AbortSignal.any([signal, opts.signal]) });
      if (r.status === 200) metrics.ok++;
      if (r.status === 429) metrics.limited++;
      return r;
    },
  });
  const observe = createObserver({ quote, now });
  let sol;
  return async (input) => {
    signal.throwIfAborted();
    // Coalesce outages for the rest of this tick. Never use a stale reference.
    if (!sol || (sol.solObservedAt != null && now() - sol.solObservedAt > 8000))
      sol = await solReference(signal, now);
    signal.throwIfAborted();
    return observe({ ...input, ...sol, decimals: input.decimals ?? decimals.get(input.mint) });
  };
}

export async function researchTick(frame, ctx, options = {}) {
  const { query, signal } = ctx;
  const {
    now = Date.now,
    api = providers(() => {}),
    researchKey = process.env.KEEL_RESEARCH_GROQ_API_KEY,
  } = options;
  const discovery = frame.mode === "Discovery";
  const events = discovery
    ? frame.log.filter((x) => x.facts?.lockId && x.facts.source === "tracked")
    : [];
  const positions = await query(`select distinct mint,lock_id::text as "lockId",source
   from public.keel_research_episodes where status='Open' and source='tracked' limit 12`);
  const ids = [...new Set([...positions, ...events].map((x) => x.mint))];
  const tokens = ids.length
    ? await query("select mint,decimals from public.tokens where mint=any($1::text[])", [ids])
    : [];
  const decimals = new Map(tokens.map((t) => [t.mint, t.decimals]));
  const observe = options.observe ?? observer({ ...ctx, now, decimals });
  const run = createResearchRunner({ query, observe });
  const quotes = positions.length
    ? await api.quotes(positions.map((x) => x.mint)).catch(() => ({}))
    : {};
  for (const candidate of positions) {
    signal.throwIfAborted();
    await run({ candidate, at: now(), market: quotes[candidate.mint], marksOnly: true });
  }
  await settleDelayed(query, api, now);
  if (!discovery) return;
  // Observe breadth only, without using the label to decide entries.
  const [breadth] = events.length
    ? await query(
        `select count(*)::int n,avg((gain_pct>0)::int)::float8 positive
   from public.conf80_locks where locked_at between $1::timestamptz-interval '6 hours' and $1
   and last_updated_at between $1::timestamptz-interval '30 minutes' and $1 and gain_pct is not null`,
        [new Date(frame.at)],
      )
    : [];
  const regime =
    !breadth || breadth.n < 20
      ? null
      : breadth.positive >= 0.6
        ? "Strong"
        : breadth.positive <= 0.4
          ? "Weak"
          : "Normal";
  let extraReview = false;
  for (const event of events) {
    signal.throwIfAborted();
    const q = event.facts;
    const risk = frame.safetyReports?.get(q.mint);
    const candidate = {
      mint: q.mint,
      source: q.source,
      lockId: q.lockId,
      attempt: q.attempt,
      wallets: q.wallets,
    };
    let review = q.aiStatus === "unavailable" ? { status: "unavailable" } : undefined;
    if (event.snapshot) review = JSON.parse(event.snapshot).thesis;
    // C may qualify where Primary never requested AI. Use only the explicitly configured Research key, which may share Groq quota.
    if (
      !review &&
      researchKey?.trim() &&
      !extraReview &&
      String(gate(q, risk)).startsWith("Score ")
    ) {
      extraReview = true;
      review = await api.think({ ...q, rug: risk.score_normalised }, { researchKey }).catch(() => null);
    }
    const at = now();
    const rows = await run({
      candidate,
      market: q,
      risk,
      review,
      at,
      regime,
      entriesOnly: true,
      dataDegraded: Boolean(
        q.used_cache ||
        q.missing_fields?.length ||
        q.aiStatus === "unavailable" ||
        q.safety === "Safety pending",
      ),
    });
    await queueRejections(query, rows, q, at);
  }
  // Primary intentionally does not send special sources through its due queue.
  const held =
    await query(`select c.mint,c.lock_id::text as "lockId",c.source from public.keel_candidates c
   where c.source='sniper_source' and c.status='Review' and c.locked_at>=now()-interval '1 hour'
   and not exists(select from public.keel_research_episodes e where e.mint=c.mint and e.lock_id=c.lock_id)
   order by c.locked_at limit 12`);
  for (const candidate of held) await run({ candidate, at: now() });
  await expireWaiting(query);
}

export function scheduleResearch(frame, { defer, connect, enabled, timeoutMs, worker = researchTick, memory = false, sample = watch }) {
  if (!enabled) return;
  return defer(async () => {
    const result = await guardedResearch({
      id: frame.watchOnly ? null : frame.id,
      connect,
      enabled,
      timeoutMs,
      work: async (ctx) => {
        if (!frame.watchOnly) await worker(frame, ctx);
        if (memory) {
          ctx.signal.throwIfAborted();
          await sample(ctx, providers(() => {}), Date.now, frame);
          if (frame.mode === "Discovery" && !frame.watchOnly && frame.log?.length) {
            // After commit and all existing book work. Dry run cannot emit a verdict.
            await providers(() => {}, null, ctx.shadowQuery).think(null, {shadowBatch:frame.log})
              .catch(() => console.warn("Shadow context unavailable"));
          }
          if (process.env.KEEL_RUNNER_SHADOW === "1" && frame.mode === "Discovery" && !frame.watchOnly) {
            await scanRunners(ctx.shadowQuery).catch(() => console.warn("Runner study unavailable"));
          }
        }
      },
    });
    if (!["ok", "skipped"].includes(result)) console.warn("Research tick", result);
  });
}
