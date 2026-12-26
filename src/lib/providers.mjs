import { getVercelOidcToken } from "@vercel/oidc";
const env = process.env;
export const valid = (m) =>
  typeof m === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m);
async function json(url, options = {}) {
  const r = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(4500),
    cache: "no-store",
  });
  if (!r.ok) throw Error("HTTP " + r.status);
  return r.json();
}
export function pairs(data) {
  const out = {};
  for (const x of data) {
    const m = x.baseToken?.address;
    if (
      !valid(m) ||
      x.chainId !== "solana" ||
      !(+x.priceUsd > 0 && x.marketCap > 0 && x.liquidity?.usd >= 0) ||
      out[m]?.liq >= x.liquidity.usd
    )
      continue;
    out[m] = {
      mint: m,
      symbol: String(x.baseToken.symbol || "?").slice(0, 14),
      price: +x.priceUsd,
      mc: x.marketCap,
      liq: x.liquidity.usd,
      volume: x.volume?.h1,
      buys: x.txns?.m5?.buys,
      sells: x.txns?.m5?.sells,
      change: x.priceChange?.m5 ?? NaN,
      hour: x.priceChange?.h1 ?? NaN,
      age: Math.floor((Date.now() - x.pairCreatedAt) / 60000),
    };
  }
  return out;
}
export function providers(warn) {
  const dex = "https://api.dexscreener.com";
  return {
    async discover(wallets) {
      const found = new Map();
      const add = (m, w) => {
        if (valid(m)) {
          if (!found.has(m)) found.set(m, new Set());
          if (w) found.get(m).add(w);
        }
      };
      if (env.KEEL_HELIUS_API_KEY)
        await Promise.all(
          wallets
            .filter(valid)
            .slice(0, 2)
            .map(async (w) => {
              try {
                const rows = await json(
                  "https://api.helius.xyz/v0/addresses/" +
                    w +
                    "/transactions?type=SWAP&limit=10&api-key=" +
                    encodeURIComponent(env.KEEL_HELIUS_API_KEY),
                );
                for (const t of rows)
                  if (
                    !t.transactionError &&
                    t.timestamp * 1000 > Date.now() - 600000 &&
                    t.events?.swap?.nativeInput?.account === w &&
                    +t.events.swap.nativeInput.amount > 0
                  )
                    for (const o of t.events.swap.tokenOutputs || [])
                      if (
                        o.userAccount === w &&
                        +o.rawTokenAmount?.tokenAmount > 0
                      )
                        add(o.mint, w);
              } catch (e) {
                warn("Helius", e);
              }
            }),
        );
      try {
        for (const row of await json(dex + "/token-profiles/latest/v1"))
          if (row.chainId === "solana") add(row.tokenAddress);
      } catch (e) {
        warn("Discovery", e);
      }
      return [...found]
        .slice(0, 18)
        .map(([mint, set]) => ({ mint, wallets: set.size }));
    },
    async quotes(ids) {
      if (!ids.length) return {};
      return pairs(await json(dex + "/tokens/v1/solana/" + ids.join(",")));
    },
    async backup(m) {
      if (!env.BIRDEYE_API_KEY) return null;
      const { data } = await json(
        "https://public-api.birdeye.so/defi/token_overview?address=" + m,
        { headers: { "x-chain": "solana", "X-API-KEY": env.BIRDEYE_API_KEY } },
      );
      if (
        data?.address !== m ||
        ![data.price, data.mc ?? data.marketCap, data.liquidity].every(
          Number.isFinite,
        )
      )
        return null;
      return {
        price: data.price,
        mc: data.mc ?? data.marketCap,
        liq: data.liquidity,
      };
    },
    safety: (m) => json("https://api.rugcheck.xyz/v1/tokens/" + m + "/report"),
    async think(q) {
      let gateway = env.AI_GATEWAY_API_KEY;
      if (!gateway && env.VERCEL)
        try {
          gateway = await getVercelOidcToken();
        } catch {
          warn("Gateway identity");
        }
      const routes = [
        [
          "Gateway",
          "https://ai-gateway.vercel.sh/v1",
          gateway,
          "google/gemini-2.5-flash",
        ],
        [
          "Groq",
          "https://api.groq.com/openai/v1",
          env.GROQ_API_KEY,
          "openai/gpt-oss-120b",
        ],
        [
          "OpenRouter",
          "https://openrouter.ai/api/v1",
          env.OPENROUTER_API_KEY,
          "google/gemma-4-31b-it:free",
        ],
        [
          "OpenRouter GLM",
          "https://openrouter.ai/api/v1",
          env.OPENROUTER_API_KEY,
          "z-ai/glm-5.3:free",
        ],
      ];
      for (const [name, url, key, model] of routes) {
        if (!key) continue;
        try {
          const { mint, symbol, ...facts } = q;
          const data = await json(url + "/chat/completions", {
            method: "POST",
            headers: {
              authorization: "Bearer " + key,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model,
              ...(name === "Groq"
                ? {
                    response_format: { type: "json_object" },
                    reasoning_effort: "low",
                  }
                : {}),
              max_tokens: 900,
              messages: [
                {
                  role: "user",
                  content:
                    'Review these numeric Solana paper-trade facts. mc, liq and volume are USD, volume is hourly, buys/sells and change are 5m, age in minutes. Veto weak evidence. Return only JSON {"allow":boolean,"reason":"short thesis","risk":"invalidation"} ' +
                    JSON.stringify(facts),
                },
              ],
            }),
          });
          const result = JSON.parse(data.choices[0].message.content);
          if (
            typeof result.allow !== "boolean" ||
            ![result.reason, result.risk].every(
              (x) => typeof x === "string" && x.trim(),
            )
          )
            throw Error();
          return {
            model,
            allow: result.allow,
            reason: result.reason.slice(0, 180),
            risk: result.risk.slice(0, 140),
          };
        } catch (e) {
          warn(name, e);
        }
      }
      return null;
    },
  };
}
