/**
 * GMGN metrics normalisation + MemeSniper-style sub-scores (0-100).
 * Shadow / log-only: nothing here changes the live confidence or the lock rule.
 */

export type GmgnMetrics = {
  src: "rank" | "info" | "watch";
  priceUsd: number | null;
  mcapUsd: number | null;
  liqUsd: number | null;
  holderCount: number | null;
  bundlerRate: number | null;
  insiderRate: number | null;
  devHoldRate: number | null;
  top10Rate: number | null;
  rugRatio: number | null;
  smartDegen: number | null;
  renowned: number | null;
  sniperCount: number | null;
  botDegenRate: number | null;
  change5m: number | null;
  change1h: number | null;
  buys1h: number | null;
  sells1h: number | null;
  buyPressure: number | null;
  volume1h: number | null;
  volMcap: number | null;
  swaps1h: number | null;
  mintRenounced: boolean | null;
  freezeRenounced: boolean | null;
  honeypot: boolean | null;
  creatorCreated: number | null;
  twitterRenames: number | null;
  hasSocial: boolean | null;
  launchpad: string | null;
  exchange: string | null;
  createdAt: number | null;
};

export type SubScores = { safety: number; momentum: number; flow: number };
export type GmgnSnapshot = GmgnMetrics & SubScores;

type Raw = Record<string, unknown>;

export function n(value: unknown): number | null {
  if (value == null || value === "") return null;
  const v = typeof value === "number" ? value : Number(value);
  return Number.isFinite(v) ? v : null;
}

function flag(value: unknown): boolean | null {
  if (value == null || value === "") return null;
  if (typeof value === "boolean") return value;
  const v = n(value);
  return v == null ? null : v > 0;
}

function obj(value: unknown): Raw {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function maxOf(...values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v != null);
  return present.length ? Math.max(...present) : null;
}

function pressure(buys: number | null, sells: number | null): number | null {
  if (buys == null || sells == null || buys + sells <= 0) return null;
  return buys / (buys + sells);
}

function pctChange(now: number | null, then: number | null): number | null {
  if (now == null || then == null || then <= 0) return null;
  return (now / then - 1) * 100;
}

/** Row from GET /v1/market/rank (interval 1h). */
export function metricsFromRank(row: Raw): GmgnMetrics {
  const mcap = n(row.market_cap);
  const volume = n(row.volume);
  const buys = n(row.buys);
  const sells = n(row.sells);
  return {
    src: "rank",
    priceUsd: n(row.price),
    mcapUsd: mcap,
    liqUsd: n(row.liquidity),
    holderCount: n(row.holder_count),
    bundlerRate: n(row.bundler_rate),
    insiderRate: maxOf(n(row.dev_team_hold_rate), n(row.top70_sniper_hold_rate), n(row.suspected_insider_hold_rate)),
    devHoldRate: n(row.dev_team_hold_rate),
    top10Rate: n(row.top_10_holder_rate),
    rugRatio: n(row.rug_ratio),
    smartDegen: n(row.smart_degen_count),
    renowned: n(row.renowned_count),
    sniperCount: n(row.sniper_count),
    botDegenRate: n(row.bot_degen_rate),
    change5m: n(row.price_change_percent5m),
    change1h: n(row.price_change_percent1h),
    buys1h: buys,
    sells1h: sells,
    buyPressure: pressure(buys, sells),
    volume1h: volume,
    volMcap: volume != null && mcap ? volume / mcap : null,
    swaps1h: n(row.swaps),
    mintRenounced: flag(row.renounced_mint),
    freezeRenounced: flag(row.renounced_freeze_account),
    honeypot: flag(row.is_honeypot),
    creatorCreated: n(row.creator_created_count),
    twitterRenames: n(row.twitter_rename_count),
    hasSocial: Boolean(str(row.twitter_username) || str(row.website) || str(row.telegram)),
    launchpad: str(row.launchpad_platform) ?? str(row.launchpad),
    exchange: str(row.exchange) ?? str(row.migrated_pool_exchange),
    createdAt: n(row.creation_timestamp) ?? n(row.open_timestamp),
  };
}

/** Body from GET /v1/token/info. Mint/freeze come from Keel's own RPC check when GMGN omits them. */
export function metricsFromInfo(info: Raw, fallback: { mintRevoked?: boolean | null; freezeRevoked?: boolean | null } = {}): GmgnMetrics {
  const stat = obj(info.stat);
  const tags = obj(info.wallet_tags_stat);
  const dev = obj(info.dev);
  const price = obj(info.price);
  const link = obj(info.link);
  const priceNow = n(price.price) ?? n(info.price);
  const supply = n(info.circulating_supply) ?? n(info.total_supply);
  const mcap = priceNow != null && supply != null ? priceNow * supply : null;
  const buys = n(price.buys_1h);
  const sells = n(price.sells_1h);
  const volume = n(price.volume_1h);
  return {
    src: "info",
    priceUsd: priceNow,
    mcapUsd: mcap,
    liqUsd: n(info.liquidity),
    holderCount: n(stat.holder_count) ?? n(info.holder_count),
    bundlerRate: n(stat.top_bundler_trader_percentage),
    insiderRate: maxOf(n(stat.dev_team_hold_rate), n(stat.creator_hold_rate), n(stat.top70_sniper_hold_rate)),
    devHoldRate: maxOf(n(stat.dev_team_hold_rate), n(stat.creator_hold_rate)),
    top10Rate: n(stat.top_10_holder_rate),
    rugRatio: null,
    smartDegen: n(tags.smart_wallets),
    renowned: n(tags.renowned_wallets),
    sniperCount: n(tags.sniper_wallets),
    botDegenRate: n(stat.bot_degen_rate),
    change5m: pctChange(priceNow, n(price.price_5m)),
    change1h: pctChange(priceNow, n(price.price_1h)),
    buys1h: buys,
    sells1h: sells,
    buyPressure: pressure(buys, sells),
    volume1h: volume,
    volMcap: volume != null && mcap ? volume / mcap : null,
    swaps1h: n(price.swaps_1h),
    mintRenounced: fallback.mintRevoked ?? null,
    freezeRenounced: fallback.freezeRevoked ?? null,
    honeypot: null,
    creatorCreated: n(stat.creator_created_count) ?? n(dev.creator_open_count),
    twitterRenames: Array.isArray(dev.twitter_name_change_history) ? dev.twitter_name_change_history.length : null,
    hasSocial: Boolean(str(link.twitter_username) || str(link.website) || str(link.telegram)),
    launchpad: str(info.launchpad_platform) ?? str(info.launchpad),
    exchange: null,
    createdAt: n(info.creation_timestamp) ?? n(info.open_timestamp),
  };
}

const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

export function scoreSafety(m: GmgnMetrics): number {
  if (m.honeypot) return 0;
  let s = 50;
  if (m.mintRenounced) s += 15;
  if (m.freezeRenounced) s += 10;
  s -= (m.rugRatio ?? 0) * 40;
  s -= (m.bundlerRate ?? 0) * 25;
  s -= (m.insiderRate ?? 0) * 20;
  s -= Math.max(0, (m.top10Rate ?? 0) - 0.3) * 50;
  const created = m.creatorCreated ?? 0;
  if (created > 50) s -= 15;
  else if (created > 20) s -= 8;
  const holders = m.holderCount ?? 0;
  if (holders > 500) s += 10;
  else if (holders > 100) s += 5;
  else if (m.holderCount != null && holders < 5) s -= 10;
  return clamp(s);
}

export function scoreMomentum(m: GmgnMetrics): number {
  let s = 40;
  const h1 = m.change1h ?? 0;
  if (h1 > 500) s += 40;
  else if (h1 > 200) s += 30;
  else if (h1 > 100) s += 20;
  else if (h1 > 50) s += 12;
  else if (h1 > 20) s += 6;
  else if (h1 > 0) s += 3;
  else if (h1 < -30) s -= 20;
  else if (h1 < 0) s -= 8;
  const m5 = m.change5m ?? 0;
  if (m5 > 20) s += 6;
  else if (m5 > 5) s += 3;
  else if (m5 < -20) s -= 10;
  else if (m5 < 0) s -= 3;
  const ratio = m.volMcap ?? 0;
  if (ratio > 10) s += 20;
  else if (ratio > 5) s += 12;
  else if (ratio > 2) s += 6;
  else if (ratio > 1) s += 3;
  const swaps = m.swaps1h ?? 0;
  if (swaps > 5000) s += 10;
  else if (swaps > 1000) s += 5;
  else if (swaps > 100) s += 2;
  if (m.buyPressure != null) s += (m.buyPressure - 0.5) * 30;
  return clamp(s);
}

export function scoreFlow(m: GmgnMetrics): number {
  let s = 30;
  s += Math.min((m.renowned ?? 0) * 6, 18);
  s += Math.min((m.smartDegen ?? 0) * 4, 12);
  if (m.buyPressure != null) s += (m.buyPressure - 0.5) * 40;
  s -= (m.botDegenRate ?? 0) * 20;
  if (m.hasSocial) s += 5;
  s -= (m.twitterRenames ?? 0) * 5;
  return clamp(s);
}

export function snapshot(m: GmgnMetrics): GmgnSnapshot {
  return { ...m, safety: scoreSafety(m), momentum: scoreMomentum(m), flow: scoreFlow(m) };
}

export type Tag = { label: string; tone: "bad" | "warn" | "good"; kind?: "sm" | "kol" };

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Warning / info tags shown next to a lock. Thresholds follow MemeSniper + AI Trader conventions. */
export function tagsFor(m: Partial<GmgnMetrics> | null | undefined, late: boolean, conviction = false): Tag[] {
  const tags: Tag[] = [];
  if (conviction) tags.push({ label: "Conviction $500k–$50M", tone: "warn" });
  else if (late) tags.push({ label: "Late $200k–$500k", tone: "warn" });
  if (!m) return tags;
  if (m.honeypot) tags.push({ label: "Honeypot", tone: "bad" });
  if (m.rugRatio != null && m.rugRatio > 0.3) tags.push({ label: `Rug ${pct(m.rugRatio)}`, tone: "bad" });
  if (m.bundlerRate != null && m.bundlerRate > 0.3) tags.push({ label: `Bot ${pct(m.bundlerRate)}`, tone: "bad" });
  if (m.devHoldRate != null && m.devHoldRate > 0.1) tags.push({ label: `Dev ${pct(m.devHoldRate)}`, tone: "warn" });
  else if (m.insiderRate != null && m.insiderRate > 0.1) tags.push({ label: `Insider ${pct(m.insiderRate)}`, tone: "warn" });
  if (m.top10Rate != null && m.top10Rate > 0.35) tags.push({ label: `Top10 ${pct(m.top10Rate)}`, tone: "warn" });
  if (m.creatorCreated != null && m.creatorCreated > 20) tags.push({ label: `Serial dev ${m.creatorCreated}`, tone: "warn" });
  if (m.mintRenounced === false) tags.push({ label: "Mint open", tone: "warn" });
  if (m.freezeRenounced === false) tags.push({ label: "Freeze open", tone: "warn" });
  if (m.mintRenounced && m.freezeRenounced) tags.push({ label: "Mint+Freeze ✓", tone: "good" });
  if (m.smartDegen) tags.push({ label: `SM ${m.smartDegen}`, tone: "good", kind: "sm" });
  if (m.renowned) tags.push({ label: `KOL ${m.renowned}`, tone: "good", kind: "kol" });
  return tags;
}
