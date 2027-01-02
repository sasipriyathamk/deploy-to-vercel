/**
 * Multi-source capture: field registry, merge and completeness. Pure functions, no I/O.
 * Record/display only: nothing here feeds Keel's scores, vetoes or alerts.
 */

export type SourceId =
  | "dex"
  | "gecko"
  | "jup"
  | "jup_quote"
  | "rugcheck"
  | "gmgn_info"
  | "gmgn_holders"
  | "gmgn_cache"
  | "dex_orders"
  | "helius_once";

export const SOURCE_LABEL: Record<SourceId, string> = {
  dex: "DexScreener",
  gecko: "GeckoTerminal",
  jup: "Jupiter tokens",
  jup_quote: "Jupiter quote",
  rugcheck: "RugCheck",
  gmgn_info: "GMGN token info",
  gmgn_holders: "GMGN top holders",
  gmgn_cache: "GMGN (Keel cache)",
  dex_orders: "DexScreener orders",
  helius_once: "Helius trace (once)",
};

export type FieldValue = number | string | boolean | string[] | null;
export type Parsed = Record<string, FieldValue | undefined>;

export type SourceResult = {
  source: SourceId;
  /** ok = answered (values may still be absent), error = no usable answer, skipped = policy/quota (not called). */
  status: "ok" | "error" | "skipped";
  http?: number | null;
  reason?: string | null;
  latencyMs?: number | null;
  attempts?: number;
  fetchedAt?: string;
  parsed?: Parsed | null;
  raw?: unknown;
};

export type FieldStatus = "landed" | "missing" | "source_error" | "n_a";

export type GroupId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

export const GROUP_LABEL: Record<GroupId, string> = {
  1: "Market",
  2: "Pool & pair",
  3: "Holders",
  4: "Dev & creator",
  5: "Safety",
  6: "Organic activity",
  7: "Exit check",
  8: "Smart wallets",
  9: "Launch bundle",
  10: "Funding trace",
  11: "Socials",
};

export type FieldFormat = "usd" | "price" | "pct" | "num" | "int" | "bool" | "text" | "addr" | "time" | "list";

export type FieldDef = {
  key: string;
  group: GroupId;
  label: string;
  sources: SourceId[];
  fmt: FieldFormat;
  /** Relative tolerance (numbers) before two sources count as disagreeing. Absent = no disagreement check. */
  tol?: number;
  /** Absolute tolerance in value units (e.g. percentage points). */
  abs?: number;
};

const F = (key: string, group: GroupId, label: string, sources: SourceId[], fmt: FieldFormat, extra: Partial<FieldDef> = {}): FieldDef => ({
  key,
  group,
  label,
  sources,
  fmt,
  ...extra,
});

export const FIELDS: FieldDef[] = [
  // 1 Market
  F("price_usd", 1, "Price", ["dex", "gecko", "jup"], "price", { tol: 0.25 }),
  F("mcap_usd", 1, "Market cap", ["dex", "gecko", "jup"], "usd", { tol: 0.25 }),
  F("liq_usd", 1, "Liquidity", ["dex", "gecko", "jup"], "usd", { tol: 0.5 }),
  F("vol_m5", 1, "Volume 5m", ["dex", "gecko", "jup"], "usd"),
  F("vol_h1", 1, "Volume 1h", ["dex", "gecko", "jup"], "usd"),
  F("vol_h24", 1, "Volume 24h", ["dex", "gecko"], "usd"),
  F("buys_m5", 1, "Buys 5m", ["dex", "gecko", "jup"], "int"),
  F("sells_m5", 1, "Sells 5m", ["dex", "gecko", "jup"], "int"),
  F("buys_h1", 1, "Buys 1h", ["dex", "gecko", "jup"], "int"),
  F("sells_h1", 1, "Sells 1h", ["dex", "gecko", "jup"], "int"),
  F("chg_m5", 1, "Price change 5m", ["dex", "gecko", "jup"], "pct"),
  F("chg_h1", 1, "Price change 1h", ["dex", "gecko", "jup"], "pct"),
  F("chg_h24", 1, "Price change 24h", ["dex", "gecko", "jup"], "pct"),
  F("pair_created_at", 1, "Pair created", ["dex", "gecko", "jup"], "time"),
  // 2 Pool & pair
  F("pool_address", 2, "Main pool", ["rugcheck", "dex", "gecko", "jup"], "addr"),
  F("dex_id", 2, "DEX", ["dex", "rugcheck", "gecko"], "text"),
  F("quote_mint", 2, "Quote asset mint", ["rugcheck", "dex", "gecko"], "addr"),
  F("quote_symbol", 2, "Quote asset", ["dex", "gecko", "rugcheck"], "text"),
  F("quote_is_sol", 2, "Quoted in SOL", ["rugcheck", "dex", "gecko"], "bool"),
  F("token_program", 2, "Token program", ["jup", "rugcheck"], "text"),
  F("token2022_ext", 2, "Token-2022 extensions", ["rugcheck"], "list"),
  F("pool_supply_pct", 2, "Supply in pools", ["rugcheck", "gmgn_holders"], "pct", { abs: 10 }),
  F("market_count", 2, "Markets / pairs", ["rugcheck", "dex"], "int"),
  // 3 Holders
  F("holder_count", 3, "Holders", ["rugcheck", "jup", "gmgn_info", "gmgn_cache"], "int", { tol: 0.5 }),
  F("top1_pct", 3, "Top holder (excl. pool)", ["rugcheck", "gmgn_holders"], "pct", { abs: 5 }),
  F("top10_pct", 3, "Top 10 (excl. pool)", ["rugcheck", "jup", "gmgn_info", "gmgn_cache"], "pct", { abs: 10 }),
  F("insider_networks", 3, "Insider networks", ["rugcheck"], "int"),
  F("insider_net_max_size", 3, "Largest insider network", ["rugcheck"], "int"),
  F("insider_supply_pct", 3, "Insider-network supply", ["rugcheck"], "pct"),
  F("graph_insiders", 3, "Graph insiders", ["rugcheck"], "int"),
  F("known_accounts", 3, "Known accounts", ["rugcheck"], "list"),
  F("holder_change_1h", 3, "Holder change 1h", ["jup"], "pct"),
  // 4 Dev
  F("creator", 4, "Creator", ["rugcheck", "gmgn_info"], "addr"),
  F("dev_wallet", 4, "Deployer (signer)", ["jup"], "addr"),
  F("deploy_platform", 4, "Deploy tool", ["rugcheck"], "text"),
  F("launchpad", 4, "Launchpad", ["jup", "rugcheck", "gmgn_info", "gecko"], "text"),
  F("dev_mints", 4, "Dev tokens launched", ["jup", "gmgn_info"], "int", { tol: 0.2 }),
  F("dev_migrations", 4, "Dev graduations", ["jup", "gmgn_info"], "int", { tol: 0.2 }),
  F("dev_balance_pct", 4, "Dev balance", ["jup", "gmgn_info", "rugcheck"], "pct", { abs: 5 }),
  F("dev_sold", 4, "Dev sold out", ["gmgn_info"], "bool"),
  F("dev_funded_from", 4, "Dev funded from", ["gmgn_info"], "text"),
  // 5 Safety
  F("mint_revoked", 5, "Mint authority revoked", ["rugcheck", "jup"], "bool"),
  F("freeze_revoked", 5, "Freeze authority revoked", ["rugcheck", "jup"], "bool"),
  F("lp_locked_pct", 5, "LP locked", ["rugcheck"], "pct"),
  F("lp_unlocked_usd", 5, "Unlocked LP (USD)", ["rugcheck"], "usd"),
  F("lockers_count", 5, "Lockers", ["rugcheck"], "int"),
  F("risks", 5, "Risk flags", ["rugcheck"], "list"),
  F("risk_score", 5, "RugCheck score (0-100, low=safe)", ["rugcheck"], "num"),
  F("rugged", 5, "Rugged", ["rugcheck"], "bool"),
  F("jup_is_sus", 5, "Jupiter suspicious", ["jup"], "bool"),
  F("mutable_metadata", 5, "Metadata mutable", ["rugcheck"], "bool"),
  F("transfer_fee_pct", 5, "Transfer fee", ["rugcheck"], "pct"),
  // 6 Organic
  F("organic_score", 6, "Organic score", ["jup"], "num"),
  F("organic_label", 6, "Organic label", ["jup"], "text"),
  F("organic_buyers_24h", 6, "Organic buyers 24h", ["jup"], "int"),
  F("traders_24h", 6, "Traders 24h", ["jup"], "int"),
  F("organic_vol_pct", 6, "Organic share of volume", ["jup"], "pct"),
  F("organic_buy_vol_24h", 6, "Organic buy volume 24h", ["jup"], "usd"),
  // 7 Exit
  F("exit_impact_500", 7, "Sell $500 impact", ["jup_quote"], "pct"),
  F("exit_impact_1k", 7, "Sell $1k impact", ["jup_quote"], "pct"),
  F("exit_impact_5k", 7, "Sell $5k impact", ["jup_quote"], "pct"),
  // 8 Smart wallets
  F("smart_count", 8, "Smart wallets", ["gmgn_info", "gmgn_cache"], "int"),
  F("renowned_count", 8, "Renowned wallets", ["gmgn_info", "gmgn_cache"], "int"),
  F("sniper_count", 8, "Snipers", ["gmgn_info", "gmgn_cache"], "int"),
  F("bundler_count", 8, "Bundler wallets", ["gmgn_info"], "int"),
  F("bundler_pct", 8, "Bundler share", ["gmgn_info", "gmgn_cache"], "pct"),
  F("fresh_wallet_pct", 8, "Fresh wallets", ["gmgn_info"], "pct"),
  F("bot_degen_pct", 8, "Bot traders", ["gmgn_info", "gmgn_cache"], "pct"),
  F("top_holders_in_profit", 8, "Top-20 holders in profit", ["gmgn_holders"], "text"),
  F("top_holders_avg_pnl", 8, "Top-20 avg PnL", ["gmgn_holders"], "pct"),
  F("top_holder_tags", 8, "Top-holder tags", ["gmgn_holders"], "list"),
  // 9 Launch bundle (Helius, once per token)
  F("launch_slot", 9, "Launch slot", ["helius_once"], "int"),
  F("launch_window_supply_pct", 9, "Bought in first 3 slots", ["helius_once"], "pct"),
  F("launch_bundle_wallets", 9, "Launch-window buyers", ["helius_once"], "int"),
  F("launch_bundle_held_pct", 9, "Launch buyers still hold", ["helius_once"], "pct"),
  F("early_buyers", 9, "Early buyers (first txs)", ["helius_once"], "int"),
  F("early_buyers_retained", 9, "Early buyers still holding", ["helius_once"], "text"),
  F("early_buyers_held_pct", 9, "Early buyers' supply now", ["helius_once"], "pct"),
  // 10 Funding trace (Helius, once per token)
  F("deployer_funder", 10, "Deployer funded by", ["helius_once"], "addr"),
  F("traced_wallets", 10, "Wallets traced", ["helius_once"], "int"),
  F("shared_funder_groups", 10, "Shared-funder groups", ["helius_once"], "int"),
  F("largest_shared_funder", 10, "Largest shared-funder group", ["helius_once"], "int"),
  F("funded_by_deployer", 10, "Wallets funded by deployer", ["helius_once"], "int"),
  // 11 Socials
  F("website", 11, "Website", ["dex", "jup", "gmgn_info"], "text"),
  F("twitter", 11, "X / Twitter", ["dex", "jup", "gmgn_info"], "text"),
  F("telegram", 11, "Telegram", ["dex", "gmgn_info"], "text"),
  F("dex_paid", 11, "DexScreener paid profile", ["dex_orders", "gmgn_info"], "bool"),
  F("dex_boosts", 11, "DexScreener boosts", ["dex_orders", "dex"], "int"),
];

export const FULL_GROUPS: GroupId[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
export const LIGHT_GROUPS: GroupId[] = [1, 3, 6, 7, 8];

export type SnapshotKind = "discovery" | "lock" | "f15" | "f60" | "f360" | "trigger" | "manual";

export function groupsForKind(kind: SnapshotKind | string): GroupId[] {
  return kind === "discovery" || kind === "lock" || kind === "manual" ? FULL_GROUPS : LIGHT_GROUPS;
}

export function fieldsForGroups(groups: number[]): FieldDef[] {
  const set = new Set(groups);
  return FIELDS.filter((f) => set.has(f.group));
}

/** Compact per-field record stored on the snapshot. */
export type MergedField = {
  /** value */
  v: FieldValue;
  /** status */
  st: FieldStatus;
  /** source that supplied v */
  s?: SourceId;
  /** reason (missing / error / n_a) */
  r?: string;
  /** other sources' values when they disagree (kept, never dropped) */
  alt?: Partial<Record<SourceId, FieldValue>>;
};

export type MergeContext = {
  /** Live GMGN calls only at discovery/lock/manual; follow-ups read Keel's own GMGN cache. */
  lightSnapshot: boolean;
};

function present(value: FieldValue | undefined): value is Exclude<FieldValue, null> {
  if (value === undefined || value === null) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length > 0;
  return true;
}

function differs(def: FieldDef, a: FieldValue, b: FieldValue): boolean {
  if (typeof a === "number" && typeof b === "number") {
    if (def.abs != null) return Math.abs(a - b) > def.abs;
    if (def.tol != null) {
      const base = Math.max(Math.abs(a), Math.abs(b));
      return base > 0 && Math.abs(a - b) / base > def.tol;
    }
    return false;
  }
  if (typeof a === "boolean" && typeof b === "boolean") return a !== b;
  if (typeof a === "string" && typeof b === "string" && (def.fmt === "addr" || def.fmt === "text")) {
    return def.tol != null || def.abs != null ? a.toLowerCase() !== b.toLowerCase() : false;
  }
  return false;
}

/** Fields that disagree on booleans/addresses are always worth a note. */
const ALWAYS_COMPARE = new Set(["mint_revoked", "freeze_revoked", "quote_mint", "pool_address"]);

function naReason(def: FieldDef, values: Map<SourceId, Parsed>, ctx: MergeContext): string | null {
  const any = (key: string): FieldValue | undefined => {
    for (const parsed of values.values()) {
      const v = parsed[key];
      if (present(v)) return v;
    }
    return undefined;
  };
  const program = any("token_program");
  const classic = typeof program === "string" && !/2022|Tokenz/i.test(program);
  if ((def.key === "token2022_ext" || def.key === "transfer_fee_pct") && classic) return "classic SPL token (no Token-2022 extensions)";
  if (def.group === 7) {
    const price = any("price_usd");
    if (!present(price)) return "no price to size the quote";
  }
  if (ctx.lightSnapshot && def.sources.every((s) => s === "gmgn_info" || s === "gmgn_holders")) {
    return "live GMGN only at discovery, lock and refresh (quota)";
  }
  if (ctx.lightSnapshot && def.sources.every((s) => s === "dex_orders")) return "checked at discovery, lock and refresh";
  if (def.key === "funded_by_deployer" || def.key === "deployer_funder") {
    const deployer = any("dev_wallet") ?? any("creator");
    if (!present(deployer) && !values.has("helius_once")) return "no deployer known";
  }
  return null;
}

export type MergeResult = {
  fields: Record<string, MergedField>;
  landed: number;
  missing: number;
  errors: number;
  na: number;
  total: number;
  disagreements: number;
};

/**
 * Merge every source's parsed values into one field set. Values are never dropped for quality:
 * the first source (priority order) with a value wins, other sources' different values are kept in `alt`.
 */
export function mergeSources(groups: number[], results: SourceResult[], ctx: MergeContext): MergeResult {
  const bySource = new Map<SourceId, SourceResult>();
  for (const r of results) bySource.set(r.source, r);
  const okValues = new Map<SourceId, Parsed>();
  for (const r of results) if (r.status === "ok" && r.parsed) okValues.set(r.source, r.parsed);

  const fields: Record<string, MergedField> = {};
  let landed = 0;
  let missing = 0;
  let errors = 0;
  let na = 0;
  let disagreements = 0;
  const defs = fieldsForGroups(groups);
  for (const def of defs) {
    let winner: { s: SourceId; v: FieldValue } | null = null;
    const alt: Partial<Record<SourceId, FieldValue>> = {};
    for (const s of def.sources) {
      const v = okValues.get(s)?.[def.key];
      if (!present(v)) continue;
      if (!winner) winner = { s, v };
      else if (differs(def, winner.v, v) || (ALWAYS_COMPARE.has(def.key) && String(winner.v) !== String(v))) alt[s] = v;
    }
    if (winner) {
      const row: MergedField = { v: winner.v, st: "landed", s: winner.s };
      if (Object.keys(alt).length) {
        row.alt = alt;
        disagreements += 1;
      }
      fields[def.key] = row;
      landed += 1;
      continue;
    }
    const reasonNa = naReason(def, okValues, ctx);
    if (reasonNa) {
      fields[def.key] = { v: null, st: "n_a", r: reasonNa };
      na += 1;
      continue;
    }
    const tried = def.sources.map((s) => bySource.get(s)).filter((r): r is SourceResult => r != null);
    const answered = tried.filter((r) => r.status === "ok");
    if (answered.length > 0) {
      const explicit = answered.map((r) => r.parsed?.[`${def.key}__why`] ?? r.parsed?.[`${def.group === 1 ? "price_usd" : def.key}__why`]).find((w) => typeof w === "string");
      const failed = tried.filter((r) => r.status !== "ok").map((r) => `${SOURCE_LABEL[r.source]}: ${r.reason ?? r.status}`);
      const base = typeof explicit === "string" ? explicit : `${answered.map((r) => SOURCE_LABEL[r.source]).join(", ")} returned no value`;
      fields[def.key] = { v: null, st: "missing", r: [base, ...failed].join("; ").slice(0, 240) };
      missing += 1;
      continue;
    }
    const reasons = tried.length
      ? tried.map((r) => `${SOURCE_LABEL[r.source]}: ${r.reason ?? r.status}`).join("; ")
      : "source not called yet";
    fields[def.key] = { v: null, st: "source_error", r: reasons.slice(0, 240) };
    errors += 1;
  }
  return { fields, landed, missing, errors, na, total: defs.length, disagreements };
}

/** Gecko is a fallback, not a required source after Dex recovered. */
export function needsGecko(dex: SourceResult | undefined): boolean {
  return !dex || dex.status === "error" || dex.parsed?.pair_count === 0;
}
/** True when the snapshot should go back on the retry list. */
export function retryableSources(results: SourceResult[], maxAttempts: number): SourceId[] {
  return results
    .filter((r) => r.status === "error" && (r.attempts ?? 1) < maxAttempts && r.source !== "helius_once" && (r.source !== "gecko" || needsGecko(results.find(x=>x.source==="dex"))))
    .map((r) => r.source);
}

export function retryDelayMs(attempts: number): number {
  return [60_000, 3 * 60_000, 10 * 60_000, 30 * 60_000][Math.min(3, Math.max(0, attempts - 1))]!;
}

export const MAX_SOURCE_ATTEMPTS = 4;
