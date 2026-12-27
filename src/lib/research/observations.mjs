import { createJupiterQuotes } from "./jupiter-quote.mjs";

const unavailable = { quality: "Provider unavailable", reason: "observation_error" };
const noRoute = new Set(["Missing buy route", "Missing reverse route", "Exit route disappeared"]);

// Reuse for a Research worker. Single-flight, 20s per exact request identity.
// A cached response can describe an outage, but cannot extend the 6A freshness window.
export function createObserver({
  quote = createJupiterQuotes({ shortFirstBackoff: true }),
  now = Date.now,
  random = Math.random,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const cache = new Map();
  async function fetchQuote(input) {
    try {
      let result = await quote(input);
      if (result.httpStatus === 429) {
        const delay = Math.max(0, (result.retryAt ?? now()) - now());
        // Respect longer provider cooldowns without tying up the worker.
        if (delay <= 1000) {
          await sleep(delay + 50 + Math.floor(random() * 150));
          result = { ...(await quote(input)), retried429: true };
        }
      }
      return result;
    } catch {
      return unavailable;
    }
  }
  return async (input) => {
    const key = JSON.stringify([input.mint, input.mode, input.tokens, input.decimals]);
    const at = now();
    for (const [k, v] of cache) if (at >= v.until) cache.delete(k);
    if (!cache.has(key)) cache.set(key, { until: at + 20000, promise: fetchQuote(input) });
    const r = await cache.get(key).promise;
    const entry = input.mode === "entry";
    const leg = entry ? r.buy : r.sell;
    const price = entry ? r.effectiveBuyPriceUsd : r.effectiveSellPriceUsd;
    const expired = Number.isFinite(r.expiresAt) && now() > r.expiresAt;
    const quality = expired ? "Stale quote" : r.quality;
    const verified =
      quality === "Verified quote" &&
      r.mint === input.mint &&
      r.mode === input.mode &&
      Number.isFinite(r.expiresAt) &&
      Number.isFinite(price) &&
      price > 0 &&
      r.sell?.httpStatus === 200 &&
      (entry
        ? r.buy?.httpStatus === 200 && r.sell.amount === r.buy.outAmount
        : r.sell.amount === input.tokens) &&
      /^[1-9]\d*$/.test(leg?.outAmount ?? "");
    return {
      verified,
      execution_class: quality,
      price: verified ? price : null,
      out_amount: leg?.outAmount ?? null,
      price_impact_pct: Number.isFinite(leg?.impactBps) ? leg.impactBps / 100 : null,
      round_trip_impact_pct: r.roundTripImpactPct ?? null,
      jupiter_http_status: r.httpStatus ?? r.sell?.httpStatus ?? null,
      jupiter_error_code:
        r.httpStatus === 429
          ? "jupiter_429"
          : noRoute.has(quality)
            ? "no_route"
            : expired
              ? "stale"
              : (r.reason ?? null),
      retry_code: r.retried429 ? "jupiter_429" : null,
      retried429: !!r.retried429,
      received: leg?.received ?? null,
      minimum_out: leg?.minimumOut ?? null,
      sol_source: input.solSource ?? null,
      sol_error: input.solError ?? null,
      sol_usd_micros: r.solUsdMicros ?? null,
      decimals: r.decimals ?? input.decimals ?? null,
    };
  };
}
