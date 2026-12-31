// Research only. ExactIn quotes never request a swap, signature or transaction.
import { isAddress } from "@solana/kit";

const SOL = "So11111111111111111111111111111111111111112";
const LAMPORTS = 1_000_000_000n;
const SIZE_MICRO_USD = 25_000_000n;
const MAX_AGE = 10_000;
const MAX_IMPACT_BPS = 200; // Same per-leg limit as the offline broker.
const NO_ROUTES = new Set(["COULD_NOT_FIND_ANY_ROUTE", "NO_ROUTES_FOUND", "TOKEN_NOT_TRADABLE"]);
const raw = (value) =>
  typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;

function unavailable(reason, retryable = false, httpStatus = null) {
  return { quality: "Provider unavailable", reason, retryable, httpStatus };
}

function decode(body, request, missing, status) {
  if ([200, 400, 404].includes(status) && NO_ROUTES.has(body?.errorCode ?? body?.error_code))
    return { quality: missing, reason: body.errorCode ?? body.error_code, httpStatus: status };
  if (status !== 200) return unavailable("http_error", status >= 500 || status === 408, status);
  if (
    !body ||
    body.error ||
    body.inputMint !== request.inputMint ||
    body.outputMint !== request.outputMint ||
    body.inAmount !== request.amount ||
    body.swapMode !== "ExactIn" ||
    Number(body.slippageBps) !== Number(request.slippageBps) ||
    !Array.isArray(body.routePlan)
  )
    return unavailable("invalid_response", false, status);
  if (!body.routePlan.length || body.outAmount === "0")
    return { quality: missing, reason: "no_output", httpStatus: status };
  const { outAmount, otherAmountThreshold, priceImpactPct, routePlan } = body;
  // Jupiter v1 priceImpactPct is a fraction. Keep the raw quantities as strings.
  if (
    !raw(outAmount) ||
    !raw(otherAmountThreshold) ||
    BigInt(otherAmountThreshold) > BigInt(outAmount) ||
    BigInt(otherAmountThreshold) < (BigInt(outAmount) * 99n) / 100n ||
    typeof priceImpactPct !== "string" ||
    !/^\d+(\.\d+)?$/.test(priceImpactPct) ||
    Number(priceImpactPct) > 1 ||
    routePlan.some((r) => !r?.swapInfo?.ammKey)
  )
    return unavailable("invalid_route", false, status);
  return {
    ...request,
    httpStatus: status,
    outAmount,
    minimumOut: otherAmountThreshold,
    impactBps: Number(priceImpactPct) * 10000,
    pools: routePlan.map((r) => r.swapInfo.ammKey),
    contextSlot: body.contextSlot ?? null,
  };
}

// Reuse a client across candidates so both directions respect the same 429 cooldown.
// Retry transient errors on a subsequent whole quote, never reuse a partial buy.
export function createJupiterQuotes({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  apiKey = "",
  reserveKeyed = null,
  timeoutMs = 3000,
  shortFirstBackoff = false,
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000)
    throw new RangeError("Expected 1–5000ms per leg");
  let retryAt = 0;

  async function leg(inputMint, outputMint, amount, missing) {
    const requested = now();
    if (requested < retryAt) return { ...unavailable("cooldown", true, 429), retryAt };
    const request = { inputMint, outputMint, amount, swapMode: "ExactIn", slippageBps: "100" };
    const url = "https://api.jup.ag/swap/v1/quote?" + new URLSearchParams(request);
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve(unavailable("timeout", true));
        controller.abort();
      }, timeoutMs);
    });
    async function read() {
      // No implicit paid/keyed quote from a research observer. Only a caller
      // with explicit DB-owned admission may attach a key; otherwise keyless.
      let key="";
      if(apiKey?.trim()&&reserveKeyed){
        try{if(await reserveKeyed()===true)key=apiKey.trim();}catch{}
      }
      if(controller.signal.aborted)return unavailable("timeout",true);
      const res = await fetchImpl(url, {
        signal: controller.signal,
        cache: "no-store",
        redirect: "error",
        headers: key ? { "x-api-key": key } : {},
      });
      if (res.status === 429) {
        const wait = res.headers.get("retry-after")?.trim();
        const until = /^\d+$/.test(wait) ? now() + Number(wait) * 1000 : Date.parse(wait);
        const delay = shortFirstBackoff && !retryAt ? 300 : 60_000;
        retryAt = Math.max(retryAt, until > now() ? until : now() + delay);
        return { ...unavailable("rate_limited", true, 429), retryAt };
      }
      if (![200, 400, 404].includes(res.status))
        return unavailable("http_error", res.status >= 500 || res.status === 408, res.status);
      retryAt = 0;
      const body = await res.json().catch(() => null);
      const received = now();
      const date = Date.parse(res.headers.get("date"));
      const cacheAge = Number(res.headers.get("age") ?? 0) * 1000;
      const ageMs = Number.isFinite(date) ? Math.max(cacheAge, requested - date) : cacheAge;
      if (
        received < requested ||
        !Number.isFinite(ageMs) ||
        ageMs < 0 ||
        received - requested + ageMs > MAX_AGE
      )
        return { quality: "Stale quote", reason: "response_age" };
      const result = decode(body, request, missing, res.status);
      return { ...result, requested, received, expiresAt: requested + MAX_AGE - ageMs };
    }
    try {
      return await Promise.race([read(), deadline]);
    } catch {
      return unavailable("network_error", true);
    } finally {
      clearTimeout(timer);
    }
  }

  // Supply an independently timestamped SOL/USD price in integer microdollars
  // and verified token decimals. Mark/exit use the actual open raw quantity.
  return async function quote({ mint, decimals, solUsdMicros, solObservedAt, mode = "entry", tokens }) {
    const entry = mode === "entry";
    if (
      !["entry", "mark", "exit"].includes(mode) ||
      typeof mint !== "string" ||
      !isAddress(mint) ||
      mint === SOL ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 255 ||
      (!entry && !raw(tokens))
    )
      throw new TypeError("Invalid Research quote request");
    if (!Number.isSafeInteger(solUsdMicros) || solUsdMicros <= 0 || !Number.isSafeInteger(solObservedAt))
      return unavailable("missing_sol_price");
    const stale = () => now() < solObservedAt || now() - solObservedAt > MAX_AGE;
    if (stale()) return { quality: "Stale quote", reason: "sol_price_age" };

    // Round down to the closest lamport that does not exceed $25.
    const lamports = (SIZE_MICRO_USD * LAMPORTS) / BigInt(solUsdMicros);
    if (!lamports) return unavailable("invalid_sol_price");
    const buy = entry ? await leg(SOL, mint, String(lamports), "Missing buy route") : null;
    if (buy?.quality) return { ...buy, leg: "buy" };
    if (stale() || (buy && now() > buy.expiresAt))
      return { quality: "Stale quote", reason: "expired_before_sell" };
    const quantity = entry ? buy.outAmount : tokens;
    const sell = await leg(
      mint,
      SOL,
      quantity,
      entry ? "Missing reverse route" : "Exit route disappeared",
    );
    if (sell.quality) return { ...sell, leg: "sell", buy };
    const expiresAt = Math.min(solObservedAt + MAX_AGE, buy?.expiresAt ?? Infinity, sell.expiresAt);
    if (stale() || now() > expiresAt) return { quality: "Stale quote", reason: "expired_pair" };

    // Includes embedded pool fees and impact. Do not charge those again.
    const recovered = BigInt(sell.outAmount);
    const loss = lamports - recovered;
    const usdPerToken = (amount) =>
      ((Number(amount) / 1e9) * (solUsdMicros / 1e6)) / (Number(quantity) / 10 ** decimals);
    const excessive =
      sell.impactBps > MAX_IMPACT_BPS ||
      (entry && (buy.impactBps > MAX_IMPACT_BPS || loss * 10000n > lamports * BigInt(MAX_IMPACT_BPS)));
    return {
      quality: excessive ? "Excessive impact" : "Verified quote",
      mint,
      mode,
      decimals,
      solUsdMicros,
      solObservedAt,
      buy,
      sell,
      expiresAt,
      effectiveBuyPriceUsd: entry ? usdPerToken(lamports) : null,
      effectiveSellPriceUsd: usdPerToken(recovered),
      roundTripImpactPct: entry ? (Number(loss) * 100) / Number(lamports) : null,
    };
  };
}
