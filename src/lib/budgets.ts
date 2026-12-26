export type ProviderName =
  | "dexscreener"
  | "jupiter"
  | "rugcheck"
  | "geckoterminal"
  | "rpc"
  | "helius"
  | "pump"
  | "gmgn"
  | "jupiter_lite"
  | "coingecko"
  | "birdeye";

/** Helius RPC and the enhanced transactions API share one key, so they share one gate. */
export function providerGate(provider: ProviderName): string {
  if (provider === "helius") return "helius";
  if (provider === "rpc" && process.env.HELIUS_API_KEY?.trim()) return "helius";
  return provider;
}

export function budgetPerMinute(provider: ProviderName): number {
  switch (provider) {
    case "dexscreener":
      return 200;
    case "jupiter":
      return process.env.JUPITER_API_KEY ? 25 : 20;
    case "rugcheck":
      return 50;
    case "geckoterminal":
      return 10; // free tier says ~30/min but a burst of 7 calls in 17s from one IP drew a 429; stay well under
    case "coingecko":
      return process.env.COINGECKO_API_KEY ? 80 : 15;
    case "birdeye":
      return 50; // free tier: 60/min, 1 req/s
    case "pump":
      return 30;
    case "gmgn":
      return 20;
    case "jupiter_lite":
      return 50;
    case "helius":
    case "rpc":
      // 25 Dec 2026: with RPC paced at 250 ms (~240/min) the old 240/min budget tripped mid-run and
      // parse runs stopped after ~1 min. 320/min leaves room for the faster pace; Helius 429s are watched.
      return process.env.HELIUS_API_KEY ? 320 : 20;
    default:
      return 10;
  }
}

export function minGapMs(provider: ProviderName): number {
  switch (provider) {
    case "rugcheck":
      return 1100;
    case "geckoterminal":
      return 3_000;
    case "coingecko":
      return process.env.COINGECKO_API_KEY ? 650 : 3_000;
    case "birdeye":
      return 1_100; // strictly <= 1 req/s on Birdeye free tier
    case "jupiter":
      return process.env.JUPITER_API_KEY ? 2_000 : 2_500; // Jupiter Free Plan: 1 req/2s
    case "pump":
      return 250;
    case "gmgn":
      return 400;
    case "jupiter_lite":
      return 300;
    case "helius":
    case "rpc":
      // 25 Dec 2026: 300 ms paced RPC at exactly 200 calls/min, and parse_rpc arrivals (~130-155/min,
      // bursts up to ~200/min) plus wallet polling used nearly all of it, so the backlog never drained.
      // 200 ms allows 300/min, inside the 320/min budget below.
      return process.env.HELIUS_API_KEY ? 200 : 400;
    default:
      return 0;
  }
}

/** Numeric budget check. Counts often arrive as strings; `"3" >= "120"` is true, so both sides are coerced. */
export function exceedsProviderBudget(used: unknown, budget: unknown): boolean {
  const count = typeof used === "number" ? used : Number(used);
  const limit = typeof budget === "number" ? budget : Number(budget);
  if (!Number.isFinite(count) || !Number.isFinite(limit)) return false;
  return count >= limit;
}

/** Parsed transaction config. Versioned v0 swaps fail closed without the version field. */
export const PARSED_TX_CONFIG = {
  encoding: "jsonParsed",
  maxSupportedTransactionVersion: 1,
  commitment: "confirmed",
} as const;

export const PARSED_TX_METHOD_CONFIG = {
  maxSupportedTransactionVersion: 1,
  commitment: "confirmed",
} as const;

export function rpcUrl(): string {
  const configured = process.env.PUBLIC_RPC_URL?.trim();
  const publicRpc = "https://api.mainnet-beta.solana.com";
  if (configured && configured !== publicRpc) return configured;
  const key = process.env.HELIUS_API_KEY?.trim();
  if (key) return `https://mainnet.helius-rpc.com/?api-key=${key}`;
  return configured || publicRpc;
}
