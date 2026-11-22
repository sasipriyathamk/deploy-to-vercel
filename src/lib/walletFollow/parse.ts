import { WALLET_FOLLOW_CONFIG as CFG } from "@/lib/walletFollow/config";

export const WSOL = "So11111111111111111111111111111111111111112";
const STABLES = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

export type WfTrade = {
  signature: string;
  wallet: string;
  mint: string;
  side: "buy" | "sell";
  sol: number; // SOL equivalent spent (buy) or received (sell)
  usd: number;
  tokenAmount: number;
  priceUsd: number | null;
  blockTime: Date;
};

type Transfer = { mint?: string; fromUserAccount?: string; toUserAccount?: string; tokenAmount?: number };
type Account = { account?: string; nativeBalanceChange?: number };
type HeliusTx = {
  signature?: string;
  timestamp?: number;
  transactionError?: unknown;
  tokenTransfers?: Transfer[];
  nativeTransfers?: unknown[];
  accountData?: Account[];
};

/**
 * Wallet-side swap from a Helius enhanced tx, regardless of its `type` tag
 * (his Pump.fun router txs come tagged TRANSFER / INITIALIZE_ACCOUNT / UNKNOWN).
 * Net token delta per mint for the wallet + SOL delta (native + wSOL) + stable delta.
 */
export function parseTx(raw: unknown, wallet: string, solUsd: number): WfTrade[] {
  const tx = (raw ?? {}) as HeliusTx;
  if (!tx.signature || !tx.timestamp || tx.transactionError) return [];
  const net = new Map<string, { net: number; gross: number }>();
  let wsol = 0;
  let stable = 0;
  for (const t of tx.tokenTransfers ?? []) {
    const amt = Number(t.tokenAmount);
    if (!t.mint || !Number.isFinite(amt) || amt === 0) continue;
    const sign = t.toUserAccount === wallet ? 1 : t.fromUserAccount === wallet ? -1 : 0;
    if (!sign) continue;
    if (t.mint === WSOL) { wsol += sign * amt; continue; }
    if (STABLES.has(t.mint)) { stable += sign * amt; continue; }
    const cur = net.get(t.mint) ?? { net: 0, gross: 0 };
    cur.net += sign * amt;
    cur.gross += amt;
    net.set(t.mint, cur);
  }
  const native = (tx.accountData ?? []).find((a) => a.account === wallet)?.nativeBalanceChange ?? 0;
  const solDelta = native / 1e9 + wsol;
  const usdDelta = solDelta * solUsd + stable;
  const moved = [...net.entries()].filter(([, v]) => Math.abs(v.net) > v.gross * 0.001);
  if (moved.length !== 1) return []; // airdrops, multi-hop noise, or nothing traded
  const [mint, { net: tokens }] = moved[0];
  const side = tokens > 0 ? "buy" : "sell";
  // A buy must spend value; a sell must receive it. Ignore pure transfers.
  if (side === "buy" && usdDelta >= -0.5) return [];
  if (side === "sell" && usdDelta <= 0.05) return [];
  const usd = Math.abs(usdDelta);
  const sol = solUsd > 0 ? usd / solUsd : Math.abs(solDelta);
  const tokenAmount = Math.abs(tokens);
  return [{
    signature: tx.signature,
    wallet,
    mint,
    side,
    sol,
    usd,
    tokenAmount,
    priceUsd: tokenAmount > 0 ? usd / tokenAmount : null,
    blockTime: new Date(tx.timestamp * 1000),
  }];
}

export type GateRow = {
  first_buy_sol: number | null;
  total_buy_sol: number | null;
  buy_count: number;
  /** Adds that were a dip or a small chase (counted repeats). */
  adds_ok?: number;
  bought_tokens: number | null;
  sold_tokens: number | null;
  first_buy_at: Date | string | null;
  last_sell_at: Date | string | null;
};

export type GateResult = { stage: "candidate" | "pending" | "rejected"; reason: string; labels: string[] };

const ms = (v: Date | string | null) => (v == null ? null : new Date(v).getTime());

/** Behavioral gate from the wallet analysis. Zero API. */
export function behaviorGate(r: GateRow, now = Date.now()): GateResult {
  const first = r.first_buy_sol ?? 0;
  const bag = r.total_buy_sol ?? 0;
  const bought = r.bought_tokens ?? 0;
  const sold = r.sold_tokens ?? 0;
  const exited = bought > 0 && sold >= bought * CFG.exitedFraction;
  const firstAt = ms(r.first_buy_at) ?? now;
  const exitAt = ms(r.last_sell_at);
  const labels: string[] = [];
  const adds = r.adds_ok ?? Math.max(0, r.buy_count - 1);
  if (adds >= 1) labels.push(`Adds ×${adds}`);
  if (exited) labels.push("Wallet exited");
  if (exited && exitAt != null && exitAt - firstAt < CFG.mevExitMs) return { stage: "rejected", reason: "MEV/sandwich flip < 30s", labels };
  if (bag >= CFG.strongBagSol) return { stage: "candidate", reason: `Strong bag ${bag.toFixed(2)} SOL`, labels: ["Strong bag", ...labels] };
  if (first < CFG.dustBelowSol) return { stage: "rejected", reason: `Dust probe ${first.toFixed(2)} SOL`, labels };
  if (first < CFG.ignoreBelowSol) return { stage: "rejected", reason: `Small buy ${first.toFixed(2)} SOL`, labels };
  if (first >= CFG.convictionSol) return { stage: "candidate", reason: `Conviction ${first.toFixed(2)} SOL`, labels: ["Conviction", ...labels] };
  // 0.6–1.2 SOL: needs a repeat buy or a 2-minute hold.
  if (adds >= 1) return { stage: "candidate", reason: `Mid buy + add (dip/small chase)`, labels };
  if (exited && exitAt != null && exitAt - firstAt < CFG.holdConfirmMs) return { stage: "rejected", reason: "Dumped < 2m", labels };
  if (!exited && now - firstAt >= CFG.holdConfirmMs) return { stage: "candidate", reason: "Mid buy, held 2m+", labels: ["Held 2m", ...labels] };
  if (now - firstAt > CFG.pendingMaxMs) return { stage: "rejected", reason: "Mid buy, no confirmation", labels };
  return { stage: "pending", reason: "Mid buy, waiting 2m hold / repeat", labels };
}
