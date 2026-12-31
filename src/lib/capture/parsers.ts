/**
 * Raw API payload → flat parsed fields (same keys across sources), plus lean raw copies for storage.
 * Pure. Every parser tolerates missing/odd shapes and never throws.
 */
import type { FieldValue, Parsed } from "@/lib/capture/fields";
import { PROTOCOL_VAULT_OWNERS, knownPoolAccounts } from "@/lib/protocol-accounts";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const STABLE_OR_SOL = new Set([SOL_MINT, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);

type Rec = Record<string, unknown>;

export function rec(value: unknown): Rec {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {};
}

export function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function str(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t ? t : null;
}

function round(n: number | null, digits = 4): number | null {
  if (n == null || !Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function iso(value: unknown): string | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  let ms: number;
  if (Number.isFinite(n)) ms = n < 1e12 ? n * 1000 : n;
  else if (typeof value === "string") ms = Date.parse(value);
  else return null;
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

/** Fractions (0.16) → percent (16). Only for fields documented as 0-1 rates. */
function rateToPct(value: unknown): number | null {
  const n = num(value);
  return n == null ? null : round(n * 100, 3);
}

function clean(out: Parsed): Parsed {
  const next: Parsed = {};
  for (const [k, v] of Object.entries(out)) if (v !== undefined) next[k] = v as FieldValue;
  return next;
}

// ---------------- DexScreener ----------------

type DexPair = Rec & {
  pairAddress?: string;
  dexId?: string;
  baseToken?: Rec;
  quoteToken?: Rec;
};

export function dexPairsFor(mint: string, body: unknown): DexPair[] {
  const pairs = Array.isArray(body) ? body : Array.isArray(rec(body).pairs) ? (rec(body).pairs as unknown[]) : [];
  return (pairs as DexPair[]).filter((p) => rec(p.baseToken).address === mint || rec(p.quoteToken).address === mint);
}

export function parseDex(mint: string, pairs: DexPair[]): Parsed {
  if (pairs.length === 0) return { pair_count: 0, price_usd__why: "DexScreener has no pair for this mint" } as Parsed;
  const based = pairs.filter((p) => rec(p.baseToken).address === mint);
  if(!based.length)return {pair_count:pairs.length,price_usd__why:"quote-side only: base mint is different",mcap_usd__why:"quote-side only: market cap belongs to another token",liq_usd__why:"quote-side pool not token-base evidence"} as Parsed;
  const pool = based;
  const best = pool.reduce((a, b) => ((num(rec(b.liquidity).usd) ?? 0) > (num(rec(a.liquidity).usd) ?? 0) ? b : a));
  const isBase = rec(best.baseToken).address === mint;
  const other = isBase ? rec(best.quoteToken) : rec(best.baseToken);
  const vol = rec(best.volume);
  const tx = rec(best.txns);
  const chg = rec(best.priceChange);
  const info = rec(best.info);
  let website: string | null = null;
  let twitter: string | null = null;
  let telegram: string | null = null;
  for (const p of pairs) {
    const i = rec(p.info);
    for (const w of Array.isArray(i.websites) ? i.websites : []) website = website ?? str(rec(w).url);
    for (const s of Array.isArray(i.socials) ? i.socials : []) {
      const type = String(rec(s).type ?? "").toLowerCase();
      const url = str(rec(s).url);
      if (!url) continue;
      if (type.includes("twitter") || type === "x") twitter = twitter ?? url;
      else if (type.includes("telegram")) telegram = telegram ?? url;
    }
  }
  let created: number | null = null;
  for (const p of [best]) {
    const t = num(p.pairCreatedAt);
    if (t != null && t > 0 && (created == null || t < created)) created = t;
  }
  const quoteMint = str(other.address);
  return clean({
    price_usd: isBase ? num(best.priceUsd) : null,
    mcap_usd: num(best.marketCap) ?? num(best.fdv),
    cap_origin: num(best.marketCap) != null ? "dexscreener.marketCap" : num(best.fdv) != null ? "dexscreener.fdv" : undefined,
    liq_usd: num(rec(best.liquidity).usd),
    vol_m5: num(vol.m5),
    vol_h1: num(vol.h1),
    vol_h24: num(vol.h24),
    buys_m5: num(rec(tx.m5).buys),
    sells_m5: num(rec(tx.m5).sells),
    buys_h1: num(rec(tx.h1).buys),
    sells_h1: num(rec(tx.h1).sells),
    chg_m5: num(chg.m5),
    chg_h1: num(chg.h1),
    chg_h24: num(chg.h24),
    pair_created_at: iso(created),
    pair_count: pairs.length,
    market_count: pairs.length,
    pool_address: str(best.pairAddress),
    dex_id: str(best.dexId),
    quote_mint: quoteMint,
    quote_symbol: str(other.symbol),
    quote_is_sol: quoteMint ? quoteMint === SOL_MINT : null,
    website,
    twitter,
    telegram,
    dex_boosts: num(rec(best.boosts).active) ?? (info.imageUrl ? undefined : undefined),
  });
}

export function leanDex(pairs: DexPair[]): unknown {
  return pairs.slice(0, 6);
}

// ---------------- GeckoTerminal (token?include=top_pools) ----------------

export function parseGecko(mint: string, body: unknown): Parsed {
  const data = rec(rec(body).data);
  const a = rec(data.attributes);
  if (!Object.keys(a).length || (data.id!=="solana_"+mint&&a.address!==mint)) return { price_usd__why: "GeckoTerminal exact token identity unavailable" } as Parsed;
  const included = Array.isArray(rec(body).included) ? (rec(body).included as Rec[]) : [];
  const pools = included.filter(p=>p.type==="pool"&&rec(rec(rec(p.relationships).base_token).data).id==="solana_"+mint);
  const top = pools.sort((x, y) => (num(rec(y.attributes).reserve_in_usd) ?? 0) - (num(rec(x.attributes).reserve_in_usd) ?? 0))[0];
  const pa = rec(top?.attributes);
  const rel = rec(top?.relationships);
  const relId = (k: string) => str(rec(rec(rel[k]).data).id);
  const baseId = relId("base_token");
  const quoteId = relId("quote_token");
  const strip = (id: string | null) => (id ? id.replace(/^solana_/, "") : null);
  const baseMint = strip(baseId);
  const quoteMint = baseMint === mint ? strip(quoteId) : baseMint;
  const vol = rec(a.volume_usd);
  const pvol = rec(pa.volume_usd);
  const ptx = rec(pa.transactions);
  const pchg = rec(pa.price_change_percentage);
  const lp = rec(a.launchpad_details);
  return clean({
    price_usd: num(a.price_usd),
    mcap_usd: num(a.market_cap_usd) ?? num(a.fdv_usd),
    cap_origin: num(a.market_cap_usd) != null ? "geckoterminal.marketCap" : num(a.fdv_usd) != null ? "geckoterminal.fdv" : undefined,
    liq_usd: num(a.total_reserve_in_usd),
    vol_m5: num(vol.m5) ?? num(pvol.m5),
    vol_h1: num(vol.h1) ?? num(pvol.h1),
    vol_h24: num(vol.h24) ?? num(pvol.h24),
    buys_m5: num(rec(ptx.m5).buys),
    sells_m5: num(rec(ptx.m5).sells),
    buys_h1: num(rec(ptx.h1).buys),
    sells_h1: num(rec(ptx.h1).sells),
    chg_m5: num(pchg.m5),
    chg_h1: num(pchg.h1),
    chg_h24: num(pchg.h24),
    pair_created_at: iso(pa.pool_created_at),
    pool_address: str(pa.address),
    dex_id: strip(relId("dex")),
    quote_mint: quoteMint,
    quote_is_sol: quoteMint ? quoteMint === SOL_MINT : null,
    launchpad: str(lp.launchpad_name) ?? str(lp.name) ?? null,
  });
}

// ---------------- Jupiter tokens v2 search ----------------

export function parseJupToken(row: unknown): Parsed {
  const r = rec(row);
  if (!r.id) return { price_usd__why: "Jupiter returned no row for this mint" } as Parsed;
  const audit = rec(r.audit);
  const hasAudit = Object.keys(audit).length > 0;
  const s24 = rec(r.stats24h);
  const s1h = rec(r.stats1h);
  const s5m = rec(r.stats5m);
  const winVol = (w: Rec) => (Object.keys(w).length ? round((num(w.buyVolume) ?? 0) + (num(w.sellVolume) ?? 0), 2) : null);
  const winN = (w: Rec, k: string) => (Object.keys(w).length ? num(w[k]) ?? 0 : null);
  const buyVol = num(s24.buyVolume);
  const sellVol = num(s24.sellVolume);
  const orgBuy = num(s24.buyOrganicVolume);
  const orgSell = num(s24.sellOrganicVolume);
  const totalVol = (buyVol ?? 0) + (sellVol ?? 0);
  const orgVol = (orgBuy ?? 0) + (orgSell ?? 0);
  // Jupiter omits zero/false audit keys (devMigrations, devBalancePercentage, isSus): with an audit
  // block present, an omitted key means 0 / false.
  const dflt = (v: unknown, zero: number | boolean) => (v == null ? (hasAudit ? zero : null) : v);
  const program = str(r.tokenProgram);
  return clean({
    price_usd: num(r.usdPrice),
    mcap_usd: num(r.mcap) ?? num(r.fdv),
    cap_origin: num(r.mcap) != null ? "jupiter.marketCap" : num(r.fdv) != null ? "jupiter.fdv" : undefined,
    liq_usd: num(r.liquidity),
    chg_m5: Object.keys(s5m).length ? num(s5m.priceChange) ?? 0 : null,
    chg_h1: num(s1h.priceChange),
    chg_h24: num(s24.priceChange),
    vol_m5: winVol(s5m),
    vol_h1: winVol(s1h),
    buys_m5: winN(s5m, "numBuys"),
    sells_m5: winN(s5m, "numSells"),
    buys_h1: winN(s1h, "numBuys"),
    sells_h1: winN(s1h, "numSells"),
    pair_created_at: iso(rec(r.firstPool).createdAt),
    pool_address: str(r.graduatedPool),
    token_program: program ? (program.startsWith("Tokenz") ? "Token-2022" : program.startsWith("Tokenkeg") ? "SPL Token" : program) : null,
    holder_count: num(r.holderCount),
    top10_pct: round(num(audit.topHoldersPercentage), 3),
    holder_change_1h: round(num(s1h.holderChange), 2),
    dev_wallet: str(r.dev),
    launchpad: str(r.launchpad),
    dev_mints: num(audit.devMints),
    dev_migrations: num(dflt(audit.devMigrations, 0)),
    dev_balance_pct: round(num(dflt(audit.devBalancePercentage, 0)), 3),
    mint_revoked: typeof audit.mintAuthorityDisabled === "boolean" ? audit.mintAuthorityDisabled : null,
    freeze_revoked: typeof audit.freezeAuthorityDisabled === "boolean" ? audit.freezeAuthorityDisabled : null,
    jup_is_sus: (dflt(audit.isSus, false) as boolean | null) ?? null,
    organic_score: round(num(r.organicScore), 2),
    organic_label: str(r.organicScoreLabel),
    organic_buyers_24h: num(s24.numOrganicBuyers) ?? (Object.keys(s24).length ? 0 : null),
    traders_24h: num(s24.numTraders),
    organic_vol_pct: totalVol > 0 ? round((orgVol / totalVol) * 100, 2) : null,
    organic_buy_vol_24h: orgBuy ?? (buyVol != null ? 0 : null),
    website: str(r.website),
    twitter: str(r.twitter),
    decimals: num(r.decimals),
  });
}

// ---------------- Jupiter quote (exit impact) ----------------

export type QuoteOutcome = { usd: number; impactPct: number | null; noRoute: boolean; error?: string | null; raw?: unknown };

export function parseQuote(body: unknown, status: number): { impactPct: number | null; noRoute: boolean; error: string | null } {
  const r = rec(body);
  const code = str(r.errorCode) ?? str(r.error_code);
  const err = str(r.error);
  if (code === "NO_ROUTES_FOUND" || code === "COULD_NOT_FIND_ANY_ROUTE" || (err && /no route|could not find any route/i.test(err))) {
    return { impactPct: null, noRoute: true, error: null };
  }
  const impact = num(r.priceImpactPct);
  if (impact != null) return { impactPct: round(impact * 100, 3), noRoute: false, error: null };
  return { impactPct: null, noRoute: false, error: err ?? code ?? `HTTP ${status}` };
}

export function parseQuotes(outcomes: QuoteOutcome[]): Parsed {
  const key = (usd: number) => (usd === 500 ? "exit_impact_500" : usd === 1000 ? "exit_impact_1k" : "exit_impact_5k");
  const out: Parsed = {};
  for (const o of outcomes) {
    if (o.noRoute) out[key(o.usd)] = "no route";
    else if (o.impactPct != null) out[key(o.usd)] = o.impactPct;
    else if (o.error) out[`${key(o.usd)}__why`] = `quote failed: ${o.error}`;
  }
  return out;
}

export function leanQuote(body: unknown): unknown {
  const r = rec(body);
  const plan = Array.isArray(r.routePlan) ? (r.routePlan as Rec[]) : [];
  return {
    inAmount: r.inAmount,
    outAmount: r.outAmount,
    priceImpactPct: r.priceImpactPct,
    swapUsdValue: r.swapUsdValue,
    error: r.error,
    errorCode: r.errorCode,
    route: plan.map((p) => `${rec(p.swapInfo).label ?? "?"}`),
  };
}

// ---------------- RugCheck full report ----------------

function lpAddressSet(r: Rec): Set<string> {
  const out = new Set<string>();
  for (const m of Array.isArray(r.markets) ? (r.markets as Rec[]) : []) {
    for (const k of ["pubkey", "liquidityA", "liquidityB", "liquidityAAccount", "liquidityBAccount"]) {
      const v = str(m[k]);
      if (v) out.add(v);
    }
    const lp = rec(m.lp);
    for (const k of ["lpMint"]) {
      const v = str(lp[k]);
      if (v) out.add(v);
    }
  }
  for (const addr of knownPoolAccounts(r.knownAccounts)) out.add(addr);
  for (const addr of PROTOCOL_VAULT_OWNERS) out.add(addr);
  return out;
}

export function parseRugcheck(mint: string, body: unknown): Parsed {
  const r = rec(body);
  if (!Object.keys(r).length) return { holder_count__why: "RugCheck returned an empty report" } as Parsed;
  const token = rec(r.token);
  const decimals = num(token.decimals) ?? 6;
  const supplyRaw = num(token.supply);
  const supplyUi = supplyRaw != null ? supplyRaw / 10 ** decimals : null;
  const markets = Array.isArray(r.markets) ? (r.markets as Rec[]) : [];
  const lpSet = lpAddressSet(r);
  const holders = Array.isArray(r.topHolders) ? (r.topHolders as Rec[]) : [];
  const nonPool = holders.filter((h) => !lpSet.has(String(h.address ?? "")) && !lpSet.has(String(h.owner ?? "")));
  // pct is already a percent (2.77 = 2.77%).
  const pcts = nonPool.map((h) => num(h.pct)).filter((n): n is number => n != null);
  const top10 = pcts.slice(0, 10).reduce((a, b) => a + b, 0);
  // Pool share of supply from the markets' base reserves.
  let poolBase = 0;
  let poolKnown = false;
  for (const m of markets) {
    const lp = rec(m.lp);
    const base = num(lp.base);
    if (base != null && (str(lp.baseMint) ?? str(m.mintA)) === mint) {
      poolBase += base;
      poolKnown = true;
    }
  }
  const primary = markets.reduce<Rec | null>((best, m) => {
    const liq = (num(rec(m.lp).quoteUSD) ?? 0) + (num(rec(m.lp).baseUSD) ?? 0);
    const bl = best ? (num(rec(best.lp).quoteUSD) ?? 0) + (num(rec(best.lp).baseUSD) ?? 0) : -1;
    return liq > bl ? m : best;
  }, null);
  const plp = rec(primary?.lp);
  const quoteMint = primary ? (str(primary.mintA) === mint ? str(primary.mintB) : str(primary.mintA)) ?? str(plp.quoteMint) : null;
  const nets = Array.isArray(r.insiderNetworks) ? (r.insiderNetworks as Rec[]) : [];
  const insiderHolding = nets.reduce((a, n) => a + (num(n.currentHolding) ?? 0), 0);
  const known = r.knownAccounts && typeof r.knownAccounts === "object" ? Object.values(r.knownAccounts as Rec) : [];
  const knownList = known
    .map((k) => `${String(rec(k).name ?? "?")} (${String(rec(k).type ?? "?")})`)
    .slice(0, 12);
  const risks = Array.isArray(r.risks) ? (r.risks as Rec[]) : [];
  const ext = rec(r.token_extensions);
  const activeExt = Object.entries(ext)
    .filter(([, v]) => v != null && v !== false)
    .map(([k]) => k);
  const program = str(r.tokenProgram);
  const lockers = rec(r.lockers);
  const meta = rec(r.tokenMeta);
  const creatorBalance = num(r.creatorBalance);
  const tf = rec(r.transferFee);
  const lockedPct = primary ? num(plp.lpLockedPct) : null;
  const lockedUsd = primary ? num(plp.lpLockedUSD) : null;
  const totalUsd = primary ? (num(plp.quoteUSD) ?? 0) + (num(plp.baseUSD) ?? 0) : null;
  const launchpad = rec(r.launchpad);
  return clean({
    holder_count: num(r.totalHolders),
    top1_pct: pcts.length ? round(pcts[0]!, 3) : null,
    top10_pct: pcts.length ? round(top10, 3) : null,
    insider_networks: nets.length,
    insider_net_max_size: nets.length ? Math.max(...nets.map((n) => num(n.size) ?? 0)) : 0,
    insider_supply_pct: supplyRaw && supplyRaw > 0 ? round((insiderHolding / supplyRaw) * 100, 3) : null,
    graph_insiders: num(r.graphInsidersDetected),
    known_accounts: knownList,
    creator: str(r.creator),
    deploy_platform: str(r.deployPlatform) ?? (r.deployPlatform === "" ? "none reported" : null),
    launchpad: str(launchpad.platform) ?? str(launchpad.name),
    dev_balance_pct: creatorBalance != null && supplyRaw ? round((creatorBalance / supplyRaw) * 100, 3) : null,
    mint_revoked: "mintAuthority" in token ? token.mintAuthority == null : "mintAuthority" in r ? r.mintAuthority == null : null,
    freeze_revoked: "freezeAuthority" in token ? token.freezeAuthority == null : "freezeAuthority" in r ? r.freezeAuthority == null : null,
    lp_locked_pct: lockedPct,
    lp_unlocked_usd: totalUsd != null && lockedUsd != null ? round(Math.max(0, totalUsd - lockedUsd), 2) : null,
    lockers_count: Object.keys(lockers).length,
    risks: risks.map((x) => `${String(x.name ?? "?")}${x.level ? ` [${String(x.level)}]` : ""}`),
    risk_score: num(r.score_normalised),
    rugged: typeof r.rugged === "boolean" ? r.rugged : null,
    mutable_metadata: typeof meta.mutable === "boolean" ? meta.mutable : null,
    transfer_fee_pct: num(tf.pct),
    token_program: program ? (program.startsWith("Tokenz") ? "Token-2022" : program.startsWith("Tokenkeg") ? "SPL Token" : program) : null,
    token2022_ext: program && program.startsWith("Tokenz") ? (activeExt.length ? activeExt : ["none"]) : undefined,
    pool_address: primary ? str(primary.pubkey) : null,
    dex_id: primary ? str(primary.marketType) : null,
    quote_mint: quoteMint,
    quote_is_sol: quoteMint ? quoteMint === SOL_MINT : null,
    quote_symbol: quoteMint === SOL_MINT ? "SOL" : quoteMint && STABLE_OR_SOL.has(quoteMint) ? "USD stable" : null,
    pool_supply_pct: poolKnown && supplyUi ? round((poolBase / supplyUi) * 100, 3) : null,
    market_count: markets.length,
  });
}

/** Lean copy: drop the bulky, re-fetchable parts (events, file meta, verification, extra holders). */
export function leanRugcheck(body: unknown): unknown {
  const r = { ...rec(body) };
  delete r.events;
  delete r.fileMeta;
  delete r.verification;
  delete r.lockerOwners;
  if (Array.isArray(r.topHolders)) r.topHolders = (r.topHolders as Rec[]).slice(0, 20);
  if (Array.isArray(r.markets)) {
    r.markets = (r.markets as Rec[]).slice(0, 6).map((m) => {
      const lp = { ...rec(m.lp) };
      delete lp.holders;
      return { ...m, lp };
    });
  }
  if (Array.isArray(r.insiderNetworks)) r.insiderNetworks = (r.insiderNetworks as Rec[]).slice(0, 15);
  return r;
}

// ---------------- GMGN ----------------

export function parseGmgnInfo(info: unknown): Parsed {
  const r = rec(info);
  if (!Object.keys(r).length) return { smart_count__why: "GMGN returned no token info" } as Parsed;
  const tags = rec(r.wallet_tags_stat);
  const stat = rec(r.stat);
  const dev = rec(r.dev);
  const status = str(dev.creator_token_status);
  return clean({
    holder_count: num(stat.holder_count) ?? num(r.holder_count),
    top10_pct: rateToPct(stat.top_10_holder_rate ?? dev.top_10_holder_rate),
    creator: str(dev.creator_address),
    launchpad: str(r.launchpad_platform) ?? str(r.launchpad),
    dev_mints: num(stat.creator_created_count) ?? num(r.creator_created_count),
    dev_migrations: num(dev.creator_open_count) ?? num(r.creator_open_count),
    dev_balance_pct: rateToPct(stat.creator_hold_rate),
    dev_sold: status ? status === "creator_close" : null,
    dev_funded_from: str(dev.fund_from),
    smart_count: num(tags.smart_wallets),
    renowned_count: num(tags.renowned_wallets),
    sniper_count: num(tags.sniper_wallets),
    bundler_count: num(tags.bundler_wallets),
    bundler_pct: rateToPct(stat.top_bundler_trader_percentage),
    fresh_wallet_pct: rateToPct(stat.fresh_wallet_rate),
    bot_degen_pct: rateToPct(stat.bot_degen_rate ?? stat.top_bot_degen_percentage),
    dex_paid: dev.dexscr_update_link != null ? num(dev.dexscr_update_link) === 1 : null,
    website: str(rec(r.link).website),
    twitter: (() => { const u = str(rec(r.link).twitter_username); return u ? (u.startsWith("http") ? u : `https://x.com/${u}`) : null; })(),
    telegram: str(rec(r.link).telegram),
  });
}

export function leanGmgnInfo(info: unknown): unknown {
  const r = { ...rec(info) };
  const dev = { ...rec(r.dev) };
  delete dev.twitter_name_change_history;
  r.dev = dev;
  delete r.banner;
  delete r.logo;
  return r;
}

export function parseGmgnHolders(data: unknown): Parsed {
  const r = rec(data);
  const list = Array.isArray(r.list) ? (r.list as Rec[]) : Array.isArray(data) ? (data as Rec[]) : [];
  if (!list.length) return { top_holders_in_profit__why: "GMGN returned no holders" } as Parsed;
  const isPool = (h: Rec) => num(h.addr_type) === 2 || str(h.exchange) != null;
  const pools = list.filter(isPool);
  const people = list.filter((h) => !isPool(h)).slice(0, 20);
  const pnls = people.map((h) => num(h.profit_change)).filter((n): n is number => n != null);
  const inProfit = people.filter((h) => (num(h.profit) ?? 0) > 0).length;
  const tagCount = new Map<string, number>();
  for (const h of people) {
    const tags = [...(Array.isArray(h.tags) ? h.tags : []), ...(Array.isArray(h.maker_token_tags) ? h.maker_token_tags : [])];
    for (const t of tags) if (typeof t === "string" && t !== "top_holder") tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  }
  const poolPct = pools.reduce((a, h) => a + (num(h.amount_percentage) ?? 0), 0) * 100;
  return clean({
    top1_pct: people.length ? round((num(people[0]!.amount_percentage) ?? 0) * 100, 3) : null,
    pool_supply_pct: pools.length ? round(poolPct, 3) : null,
    top_holders_in_profit: `${inProfit}/${people.length}`,
    top_holders_avg_pnl: pnls.length ? round((pnls.reduce((a, b) => a + b, 0) / pnls.length) * 100, 2) : null,
    top_holder_tags: [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, c]) => `${t} ×${c}`),
  });
}

export function leanGmgnHolders(data: unknown): unknown {
  const r = rec(data);
  const list = Array.isArray(r.list) ? (r.list as Rec[]) : [];
  return list.slice(0, 25).map((h) => ({
    address: h.address,
    addr_type: h.addr_type,
    exchange: h.exchange,
    amount_percentage: h.amount_percentage,
    usd_value: h.usd_value,
    profit: h.profit,
    profit_change: h.profit_change,
    avg_cost: h.avg_cost,
    tags: h.tags,
    maker_token_tags: h.maker_token_tags,
    start_holding_at: h.start_holding_at,
    is_suspicious: h.is_suspicious,
    transfer_in: h.transfer_in,
  }));
}

/** Keel's own GMGN cache (tokens.gmgn jsonb, refreshed by the existing GMGN step). */
export function parseGmgnCache(g: unknown): Parsed {
  const r = rec(g);
  if (!Object.keys(r).length) return { smart_count__why: "no GMGN data cached for this token yet" } as Parsed;
  return clean({
    holder_count: num(r.holderCount),
    top10_pct: rateToPct(r.top10Rate),
    smart_count: num(r.smartDegen),
    renowned_count: num(r.renowned),
    sniper_count: num(r.sniperCount),
    bundler_pct: rateToPct(r.bundlerRate),
    bot_degen_pct: rateToPct(r.botDegenRate),
  });
}

// ---------------- DexScreener orders ----------------

export function parseDexOrders(body: unknown): Parsed {
  const r = rec(body);
  const orders = Array.isArray(r.orders) ? (r.orders as Rec[]) : Array.isArray(body) ? (body as Rec[]) : [];
  const boosts = Array.isArray(r.boosts) ? (r.boosts as Rec[]) : [];
  const paid = orders.some((o) => String(o.type ?? "").toLowerCase().includes("profile") && String(o.status ?? "approved").toLowerCase() !== "rejected");
  return { dex_paid: paid, dex_boosts: boosts.length };
}
