/**
 * Extra discovery feeds (GMGN trending / signals, Dex boosts and paid profiles)
 * used to insert tokens into Keel. These are off unless SOURCES_ENABLED=1.
 * Tracked-wallet ingest and GMGN enrichment of tokens already in Keel are separate.
 */
export function sourcesIngestEnabled(): boolean {
  return process.env.SOURCES_ENABLED === "1";
}

/**
 * A token is "wallet-origin" when a tracked wallet brought it in, or later bought it.
 * Source-only rows (discovery_source set, no wallet buy) stay in the DB but are hidden
 * from Keel / Intel lists while those feeds are disabled.
 *
 * Aliases the tokens table as `t`.
 */
export const WALLET_ORIGIN_SQL = `(t.discovery_source IS NULL OR EXISTS (
  SELECT 1 FROM raw_events r
  WHERE r.mint = t.mint AND r.side = 'buy' AND COALESCE(r.err, false) = false
    AND EXISTS (SELECT 1 FROM wallets w WHERE w.address = r.wallet)
))`;
