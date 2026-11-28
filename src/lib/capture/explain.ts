/**
 * Plain-English, template-only explanations (no LLM): one-line field help, a "what changed"
 * summary between two snapshots, and sentences for the lock / A+ decision records. Client-safe.
 */
export const FIELD_HELP: Record<string, string> = {
  price_usd: "Last trade price in USD.",
  mcap_usd: "Price × circulating supply: what the market values the token at.",
  liq_usd: "Money sitting in the trading pool. More liquidity = easier to sell without moving price.",
  vol_m5: "Dollar volume traded in the last 5 minutes.",
  vol_h1: "Dollar volume traded in the last hour.",
  vol_h24: "Dollar volume traded in the last 24 hours.",
  buys_m5: "Number of buy trades in the last 5 minutes.",
  sells_m5: "Number of sell trades in the last 5 minutes.",
  buys_h1: "Number of buy trades in the last hour.",
  sells_h1: "Number of sell trades in the last hour.",
  chg_m5: "Price change over the last 5 minutes.",
  chg_h1: "Price change over the last hour.",
  chg_h24: "Price change over the last 24 hours.",
  pair_created_at: "When the main trading pool was created (token's market age).",
  pool_address: "Address of the biggest trading pool.",
  dex_id: "Which exchange the main pool is on (PumpSwap, Raydium, Meteora…).",
  quote_mint: "The asset the token is paired against.",
  quote_symbol: "Pair asset. Usually SOL; an odd pair (e.g. a stock token) is a warning sign.",
  quote_is_sol: "Whether the main pool trades against SOL.",
  token_program: "SPL Token (classic) or Token-2022 (supports extra features like fees/freeze hooks).",
  token2022_ext: "Token-2022 features switched on (transfer fees, hooks, etc.). Classic tokens have none.",
  pool_supply_pct: "Share of all tokens sitting inside trading pools.",
  market_count: "How many trading pools/pairs exist for this token.",
  holder_count: "Number of wallets holding the token.",
  top1_pct: "Share of supply held by the single biggest wallet (pools excluded).",
  top10_pct: "Share of supply held by the 10 biggest wallets (pools excluded). High = a few wallets can dump.",
  insider_networks: "Groups of linked wallets RugCheck thinks act together.",
  insider_net_max_size: "Number of wallets in the biggest linked group.",
  insider_supply_pct: "Share of supply held by linked insider groups.",
  graph_insiders: "Count of insider wallets RugCheck found in its wallet graph.",
  known_accounts: "Recognised accounts (pools, lockers, exchanges) in the holder list.",
  holder_change_1h: "Change in holder count over the last hour (Jupiter).",
  creator: "Wallet that created the token.",
  dev_wallet: "Wallet that signed the launch (deployer).",
  deploy_platform: "Launch tool used (e.g. pump.fun, rapidlaunch, uxento).",
  launchpad: "Launchpad the token started on.",
  dev_mints: "How many tokens this dev has launched. Big numbers = serial launcher.",
  dev_migrations: "How many of the dev's tokens graduated to a real pool.",
  dev_balance_pct: "Share of supply the dev still holds.",
  dev_sold: "Whether the dev has sold out completely.",
  dev_funded_from: "Where the dev wallet got its first SOL (e.g. an exchange).",
  mint_revoked: "Yes = nobody can print more tokens. Good.",
  freeze_revoked: "Yes = nobody can freeze your tokens. Good.",
  lp_locked_pct: "Share of pool liquidity that is locked or burned (can't be pulled).",
  lp_unlocked_usd: "Dollar value of liquidity that could still be pulled.",
  lockers_count: "Number of liquidity lockers holding LP.",
  risks: "Risk flags reported by RugCheck.",
  risk_score: "RugCheck risk score, 0–100. Lower is safer.",
  rugged: "RugCheck marks the token as already rugged.",
  jup_is_sus: "Jupiter's own 'suspicious token' flag.",
  mutable_metadata: "Name/image can still be changed by the creator.",
  transfer_fee_pct: "Tax taken on every transfer (Token-2022 fee).",
  organic_score: "Jupiter's 0–100 score of how much activity is real people vs bots.",
  organic_label: "Jupiter's label for the organic score (low/medium/high).",
  organic_buyers_24h: "Real (non-bot) buyers in 24h.",
  traders_24h: "All wallets that traded in 24h.",
  organic_vol_pct: "Share of 24h volume that came from real traders.",
  organic_buy_vol_24h: "Dollar buy volume from real traders in 24h.",
  exit_impact_500: "How much a $500 sell would move the price right now.",
  exit_impact_1k: "How much a $1,000 sell would move the price right now.",
  exit_impact_5k: "How much a $5,000 sell would move the price. 'no route' = can't sell that size.",
  smart_count: "Wallets GMGN tags as smart money holding the token.",
  renowned_count: "Well-known wallets (KOLs etc.) holding the token.",
  sniper_count: "Wallets that bought in the first seconds (snipers).",
  bundler_count: "Wallets that bought in bundled launch transactions.",
  bundler_share: "Share of supply bought by bundlers.",
  bundler_pct: "Share of supply bought by bundlers at launch.",
  fresh_wallet_pct: "Share of holders that are brand-new wallets (often one person's alts).",
  bot_degen_pct: "Share of trading from bot wallets.",
  top_holders_in_profit: "How many of the top-20 holders are in profit (they may sell).",
  top_holders_avg_pnl: "Average profit/loss of the top-20 holders.",
  top_holder_tags: "Labels on top holders (sniper, bundler, smart, dev…).",
  launch_slot: "Blockchain slot of the token's first transaction.",
  launch_window_supply_pct: "Share of supply bought in the first 3 blocks — high means a bundled launch.",
  launch_bundle_wallets: "Wallets that bought in those first 3 blocks.",
  launch_bundle_held_pct: "Share of supply those launch wallets still hold (exit risk if high).",
  early_buyers: "Distinct buyers in the token's first transactions.",
  early_buyers_retained: "How many early buyers still hold.",
  early_buyers_held_pct: "Share of supply early buyers still hold.",
  deployer_funder: "Who sent the deployer its first SOL.",
  traced_wallets: "Wallets whose first funder was traced.",
  shared_funder_groups: "Groups of traced wallets funded by the same wallet (likely one owner).",
  largest_shared_funder: "Size of the biggest same-funder group.",
  funded_by_deployer: "Traced wallets that the deployer itself funded.",
  website: "Project website.",
  twitter: "Project X/Twitter.",
  telegram: "Project Telegram.",
  dex_paid: "Whether the team paid for a DexScreener profile.",
  dex_boosts: "Active paid DexScreener boosts.",
};

type Val = unknown;
type Fields = Record<string, { v?: Val } | undefined> | null | undefined;

const n = (f: Fields, k: string): number | null => {
  const v = f?.[k]?.v;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
const usd = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${v.toFixed(0)}`);
const pctTxt = (v: number) => `${Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 10) / 10}%`;

function rel(label: string, a: number | null, b: number | null, fmt: (v: number) => string, minPct = 10): string | null {
  if (a == null || b == null) return null;
  if (a === 0 && b === 0) return null;
  if (a === 0) return `${label} ${fmt(a)} → ${fmt(b)}`;
  const ch = ((b - a) / Math.abs(a)) * 100;
  if (Math.abs(ch) < minPct) return null;
  return `${label} ${ch > 0 ? "up" : "down"} ${pctTxt(Math.abs(ch))} (${fmt(a)} → ${fmt(b)})`;
}
function pts(label: string, a: number | null, b: number | null, minPts: number, unit = "%"): string | null {
  if (a == null || b == null || Math.abs(b - a) < minPts) return null;
  const r = (v: number) => `${Math.round(v * 10) / 10}${unit}`;
  return `${label} ${r(a)} → ${r(b)}`;
}

/** Plain-English "what changed" from an older snapshot (a) to a newer one (b). */
export function summarizeChange(a: Fields, b: Fields): { headline: string; lines: string[] } {
  const lines: string[] = [];
  const add = (s: string | null) => { if (s) lines.push(s); };
  add(rel("Market cap", n(a, "mcap_usd"), n(b, "mcap_usd"), usd, 5));
  add(rel("Liquidity", n(a, "liq_usd"), n(b, "liq_usd"), usd));
  const va = n(a, "vol_h1"), vb = n(b, "vol_h1");
  if (va != null && vb != null && va > 0) {
    const r = vb / va;
    if (r >= 1.5) lines.push(`Volume accelerating (1h ${usd(va)} → ${usd(vb)})`);
    else if (r <= 0.6) lines.push(`Volume fading (1h ${usd(va)} → ${usd(vb)})`);
  }
  add(rel("Holders", n(a, "holder_count"), n(b, "holder_count"), (v) => Math.round(v).toLocaleString("en-IN"), 5));
  const t10 = pts("Top-10 holders", n(a, "top10_pct"), n(b, "top10_pct"), 2);
  if (t10) lines.push(`${t10}${(n(b, "top10_pct") ?? 0) < (n(a, "top10_pct") ?? 0) ? " (spreading out — healthier)" : " (concentrating — riskier)"}`);
  add(pts("Organic score", n(a, "organic_score"), n(b, "organic_score"), 5, ""));
  const ea = n(a, "exit_impact_1k"), eb = n(b, "exit_impact_1k");
  if (ea != null && eb != null && Math.abs(eb - ea) >= 1) lines.push(`Selling $1k now moves price ${pctTxt(eb)} (was ${pctTxt(ea)}) — ${eb < ea ? "easier exit" : "harder exit"}`);
  add(pts("Smart wallets", n(a, "smart_count"), n(b, "smart_count"), 1, ""));
  add(pts("Snipers", n(a, "sniper_count"), n(b, "sniper_count"), 1, ""));
  add(pts("Dev balance", n(a, "dev_balance_pct"), n(b, "dev_balance_pct"), 1));
  if (a?.dev_sold?.v === false && b?.dev_sold?.v === true) lines.push("Dev sold out between these snapshots");
  add(pts("Launch buyers still hold", n(a, "launch_bundle_held_pct"), n(b, "launch_bundle_held_pct"), 1));
  const ba = n(b, "buys_h1"), sb = n(b, "sells_h1");
  if (ba != null && sb != null && ba + sb >= 10) {
    const share = (ba / (ba + sb)) * 100;
    if (share >= 60) lines.push(`Buyers dominate the last hour (${Math.round(share)}% of trades are buys)`);
    else if (share <= 40) lines.push(`Sellers dominate the last hour (${Math.round(100 - share)}% of trades are sells)`);
  }
  const headline = lines.length ? lines.slice(0, 3).join(" · ") : "No meaningful change between these snapshots.";
  return { headline, lines };
}

/** Plain sentence for why the Conf80 lock fired and what it means. */
const ist = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) + " IST" : "—");

export function lockSentence(d: {
  confidence: number | null;
  checks: { key: string; value: string; pass: boolean }[];
  min_mcap?: { entry_mcap_usd: number | null; ready_at: string | null; crossed_at: string | null; ready_mcap_usd: number | null; waited_min: number | null } | null;
}): string {
  const v = (k: string) => d.checks.find((c) => c.key === k)?.value ?? "—";
  const missing = d.checks.filter((c) => c.key !== "confidence" && c.value.includes("—")).length;
  return `Keel locked this token because its confidence reached ${d.confidence ?? "—"} (needs above 80) and none of the safety vetoes fired: ` +
    `1h move ${v("late_red_top")}, RugCheck score ${v("severe_rug")}, insiders ${v("insiders")}, top-10 holders ${v("top10")}. ` +
    `A lock freezes the entry price and market cap so later gains or losses are measured from this moment; it is a tracking call, not a guarantee.` +
    (missing ? ` ${missing} check${missing === 1 ? " had" : "s had"} no data at lock time — Keel lets missing data pass rather than block.` : "") +
    minMcapSentence(d.min_mcap, d.checks.find((c) => c.key === "min_mcap")?.value ?? "—");
}

function minMcapSentence(m: { ready_at: string | null; crossed_at: string | null; ready_mcap_usd: number | null; waited_min: number | null } | null | undefined, value: string): string {
  if (!m) return "";
  if (!m.ready_at) return ` Market cap at lock was ${value}, above the $11k minimum entry.`;
  const usd = (n: number | null) => (n == null ? "unknown" : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${Math.round(n)}`);
  return ` It passed every other check at ${ist(m.ready_at)} while market cap was ${usd(m.ready_mcap_usd)}, below the $11k minimum, so it waited (not blocked) ` +
    `for ${m.waited_min ?? "—"} min and locked at ${ist(m.crossed_at)} once market cap reached ${value} with the other checks still passing.`;
}

/** Plain sentence for why a token became A+. */
export function aPlusSentence(path: string | null, m: Record<string, unknown> | null): string {
  const g = (k: string) => (typeof m?.[k] === "number" ? (m[k] as number) : null);
  const f = (v: number | null, s = "%") => (v == null ? "—" : `${Math.round(v * 10) / 10}${s}`);
  const route = path && /wake|path_b|72h\+/i.test(path)
    ? "an older token (over 72h) that woke up with fresh volume"
    : "a 1–72h-old token with strong volume or buying pressure";
  return `It became A+ as ${route}: liquidity ${f(g("liqMcPct"))} of market cap (needs ≥ 20%), safety ${f(g("safety"), "")} (needs ≥ 70), ` +
    `top-10 holders ${f(g("top10Pct"))} (needs ≤ 40%), 1h volume/MC ${g("volMc") == null ? "—" : (g("volMc") as number).toFixed(2)}, buy pressure ${f(g("buyPressurePct"))}. ` +
    `A+ means it passed Keel's stricter catalyst checklist on top of the normal score — a higher-quality setup, still not a guarantee.`;
}
