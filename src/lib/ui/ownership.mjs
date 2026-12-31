function numeric(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v) && Number.isFinite(+v))
    return +v;
  return null;
}
function pct(v) {
  const x = numeric(v);
  return x !== null && x >= 0 && x <= 100 ? x : null;
}
function count(v) {
  const x = numeric(v);
  return Number.isSafeInteger(x) && x > 0 ? x : null;
}
export function current(g, stamp, now = Date.now()) {
  const at = numeric(g?.at);
  const fresh = at != null && stamp != null && at <= now && now - at <= 120000;
  const rate = (v) => (fresh && pct(v) != null && +v <= 1 ? +v * 100 : null);
  const holders = fresh ? count(g?.holderCount) : null;
  return {
    holders,
    holderSource: holders ? "GMGN" : null,
    holderAt: holders ? at : null,
    top10: rate(g?.top10Rate),
    insiderPct: rate(g?.insiderRate),
  };
}
// Process-local backpressure. Do not queue a page behind a provider outage.
const nextCall = new Map();
async function json(url, headers = {}) {
  const host = new URL(url).hostname;
  const interval = {"public-api.birdeye.so":1100,"api.jup.ag":2500,"api.geckoterminal.com":2500}[host];
  if ((nextCall.get(host)??0)>Date.now()) return null;
  if(interval) nextCall.set(host,Date.now()+interval);
  try {
    const r = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(1600),
      next: { revalidate: 60 },
    });
    if (r.status===429) {
      const delay=Number(r.headers.get("retry-after"));
      nextCall.set(host,Date.now()+1000*(delay>0?delay:60));
    }
    if (r.ok) return await r.json();
  } catch {}
  return null;
}
export async function fallback(
  mint,
  read = json,
  bird = undefined,
  jup = undefined,
) {
  // Production page reads never load provider keys or spend credits. Tests may
  // inject a reader with explicit synthetic keys; authenticated refresh uses the
  // DB-owned cap in v1/intel.ts instead.
  if(read===json){bird=undefined;jup=undefined;}
  const candidates = [
    [
      "Birdeye",
      bird &&
        (() =>
          read(
            "https://public-api.birdeye.so/defi/v3/token/holder?address=" +
              mint +
              "&limit=1",
            { "X-API-KEY": bird, "x-chain": "solana" },
          )),
      (r) => (r?.success === true ? r.data?.total : null),
    ],
    [
      "Jupiter",
      jup && (() =>
        read(
          "https://api.jup.ag/tokens/v2/search?query=" + mint,
          { "x-api-key": jup },
        )),
      (r) =>
        Array.isArray(r) ? r.find((t) => t?.id === mint)?.holderCount : null,
    ],
    [
      "GeckoTerminal",
      () =>
        read(
          "https://api.geckoterminal.com/api/v2/networks/solana/tokens/" +
            mint +
            "/info",
        ),
      (r) =>
        r?.data?.attributes?.address === mint ||
        r?.data?.id === "solana_" + mint
          ? r.data.attributes?.holders?.count
          : null,
    ],
  ];
  for (const [holderSource, request, parse] of candidates) {
    if (!request) continue;
    try {
      const holders = count(parse(await request()));
      if (holders) return { holders, holderSource, holderAt: Date.now() };
    } catch {}
  }
  return { holders: null, holderSource: null, holderAt: null };
}
export function poolFacts(mint, pairs, report) {
  const primary = (Array.isArray(pairs) ? pairs : [])
    .filter(
      (p) =>
        p?.chainId === "solana" &&
        p.baseToken?.address === mint &&
        p.pairAddress &&
        numeric(p.liquidity?.usd) > 0,
    )
    .sort((a, b) => b.liquidity.usd - a.liquidity.usd)[0];
  const markets =
    report?.mint === mint && Array.isArray(report.markets)
      ? report.markets
      : [];
  const match =
    primary && markets.find((m) => m?.pubkey === primary.pairAddress);
  const exclude = new Set(
    markets
      .flatMap((m) => [
        m?.pubkey,
        m?.market?.baseVault,
        m?.market?.quoteVault,
        m?.market?.token0Vault,
        m?.market?.token1Vault,
      ])
      .filter(Boolean),
  );
  const wallets = new Map();
  if (match && Array.isArray(report.topHolders))
    for (const h of report.topHolders) {
      if (
        !h?.owner ||
        exclude.has(h.owner) ||
        exclude.has(h.address) ||
        pct(h.pct) == null
      )
        continue;
      wallets.set(h.owner, (wallets.get(h.owner) || 0) + Number(h.pct));
    }
  return {
    primaryPool: primary?.pairAddress ?? null,
    primaryLiqUsd: numeric(primary?.liquidity?.usd),
    primaryLpLockPct: pct(match?.lp?.lpLockedPct),
    largestNonPoolPct: pct(Math.max(...wallets.values())),
  };
}
/** @param {string} mint
 * @param {ReturnType<typeof current>} base
 * @returns {Promise<ReturnType<typeof current> & ReturnType<typeof poolFacts>>}
 */
export async function ownership(mint, base) {
  const [holders, pairs, report] = await Promise.all([
    base.holders ? null : fallback(mint),
    json("https://api.dexscreener.com/token-pairs/v1/solana/" + mint),
    json("https://api.rugcheck.xyz/v1/tokens/" + mint + "/report"),
  ]);
  return { ...base, ...holders, ...poolFacts(mint, pairs, report) };
}

// Bound work across refreshes. Cache misses too, so later rows can advance.
const recent = new Map();
export async function fillPage(items, lookup = fallback, now = Date.now()) {
  let budget = 1;
  await Promise.all(
    items.map(async (item) => {
      if (item.holders != null) return;
      let hit = recent.get(item.mint);
      if (!hit || hit.until <= now) {
        if (budget-- <= 0) return;
        hit = { until: now + 60000, result: lookup(item.mint) };
        if (recent.size >= 500) recent.delete(recent.keys().next().value);
        recent.set(item.mint, hit);
      }
      Object.assign(item, await hit.result);
    }),
  );
}
