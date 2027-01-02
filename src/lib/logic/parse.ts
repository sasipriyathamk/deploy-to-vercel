import { isQuoteMint } from "@/lib/logic/junk";
import { venueFromPrograms, type VenueGuess } from "@/lib/logic/venue";

/**
 * buy / sell: a swap, meaning the wallet paid or received a quote asset (SOL, WSOL, USDC, USDT, ...).
 * transfer_in / transfer_out: tokens moved with no quote leg (airdrop, spam drop, plain transfer, claim).
 * unknown: nothing readable.
 */
export type Side = "buy" | "sell" | "transfer_in" | "transfer_out" | "unknown";

/** Sides that mean the wallet actually traded. Transfers and unknown never count as a trade. */
export function isTradeSide(side: string | null | undefined): side is "buy" | "sell" {
  return side === "buy" || side === "sell";
}

export type NormalizedEvent = {
  signature: string;
  slot: number | null;
  blockTime: Date | null;
  err: boolean;
  programs: string[];
  source: string | null;
  wallet: string;
  mint: string | null;
  side: Side;
  solDelta: number | null;
  tokenDelta: number | null;
  decimals: number | null;
  /** Post-trade balance of `mint` for the wallet, when the RPC meta includes it. */
  tokenAfter?: number | null;
  venue: VenueGuess;
  raw: unknown;
};

type TokenChange = { mint: string; delta: number; decimals: number | null };

export type HeliusLike = {
  signature?: string;
  slot?: number;
  timestamp?: number;
  type?: string;
  source?: string;
  fee?: number;
  feePayer?: string;
  description?: string;
  transactionError?: unknown;
  instructions?: { programId?: string; innerInstructions?: { programId?: string }[] }[];
  tokenTransfers?: {
    fromUserAccount?: string;
    toUserAccount?: string;
    mint?: string;
    tokenAmount?: number;
  }[];
  accountData?: {
    account?: string;
    nativeBalanceChange?: number;
    tokenBalanceChanges?: {
      mint?: string;
      userAccount?: string;
      rawTokenAmount?: { tokenAmount?: string; decimals?: number };
    }[];
  }[];
};

export function extractPrograms(tx: HeliusLike): string[] {
  const ids = new Set<string>();
  for (const ix of tx.instructions ?? []) {
    if (ix.programId) ids.add(ix.programId);
    for (const inner of ix.innerInstructions ?? []) {
      if (inner.programId) ids.add(inner.programId);
    }
  }
  return [...ids];
}

export function resolveWatchedWallet(tx: HeliusLike, watched: ReadonlySet<string>): string | null {
  if (tx.feePayer && watched.has(tx.feePayer)) return tx.feePayer;
  for (const account of tx.accountData ?? []) {
    if (account.account && watched.has(account.account)) return account.account;
    for (const change of account.tokenBalanceChanges ?? []) {
      if (change.userAccount && watched.has(change.userAccount)) return change.userAccount;
    }
  }
  for (const transfer of tx.tokenTransfers ?? []) {
    if (transfer.toUserAccount && watched.has(transfer.toUserAccount)) return transfer.toUserAccount;
    if (transfer.fromUserAccount && watched.has(transfer.fromUserAccount)) return transfer.fromUserAccount;
  }
  return null;
}

function addChange(map: Map<string, TokenChange>, mint: string | undefined, delta: number, decimals: number | null) {
  if (!mint || !Number.isFinite(delta) || delta === 0) return;
  const prev = map.get(mint);
  if (prev) {
    prev.delta += delta;
    if (prev.decimals == null) prev.decimals = decimals;
    return;
  }
  map.set(mint, { mint, delta, decimals });
}

export function tokenChangesForWallet(tx: HeliusLike, wallet: string): TokenChange[] {
  const map = new Map<string, TokenChange>();
  for (const account of tx.accountData ?? []) {
    for (const change of account.tokenBalanceChanges ?? []) {
      if (change.userAccount !== wallet || !change.mint) continue;
      const decimals = change.rawTokenAmount?.decimals ?? 0;
      const raw = Number(change.rawTokenAmount?.tokenAmount ?? 0);
      const ui = Number.isFinite(raw) ? raw / 10 ** decimals : 0;
      addChange(map, change.mint, ui, decimals);
    }
  }
  if (map.size === 0) {
    for (const transfer of tx.tokenTransfers ?? []) {
      if (!transfer.mint || transfer.tokenAmount == null) continue;
      if (transfer.toUserAccount === wallet) addChange(map, transfer.mint, transfer.tokenAmount, null);
      if (transfer.fromUserAccount === wallet) addChange(map, transfer.mint, -transfer.tokenAmount, null);
    }
  }
  return [...map.values()];
}

export function solDeltaForWallet(tx: HeliusLike, wallet: string): number | null {
  let lamports = 0;
  let found = false;
  for (const account of tx.accountData ?? []) {
    if (account.account === wallet && typeof account.nativeBalanceChange === "number") {
      lamports += account.nativeBalanceChange;
      found = true;
    }
  }
  if (!found) return null;
  return lamports / 1_000_000_000;
}

/** Wrapped SOL. Native SOL is not a mint; this is the quote leg on AMM and Jupiter swaps. */
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/**
 * Ignore fee-sized native SOL movement so a priority fee is not treated as the swap quote.
 * Real sniper buys and quick sells move more SOL than this.
 */
export const SOL_FEE_NOISE = 0.00002;

export type TradeClassification = {
  side: Side;
  mint: string | null;
  tokenDelta: number | null;
  decimals: number | null;
  solDelta: number | null;
};

/** Programs that can move tokens or SOL but cannot swap. A tx made only of these is never a trade. */
export const PLAIN_PROGRAMS: ReadonlySet<string> = new Set([
  "11111111111111111111111111111111", // System
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", // SPL Token
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", // Associated Token Account
  "ComputeBudget111111111111111111111111111111",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
]);

/** AMMs, bonding curves, aggregators and routers. Presence of one means a swap was at least possible. */
export const KNOWN_SWAP_PROGRAMS: ReadonlySet<string> = new Set([
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", // pump.fun bonding curve
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", // PumpSwap
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", // Raydium AMM v4
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", // Raydium CPMM
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
  "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", // Raydium LaunchLab
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", // Meteora DLMM
  "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", // Meteora DAMM v2
  "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB", // Meteora Dynamic AMM
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN", // Meteora Dynamic Bonding Curve
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", // Orca Whirlpool
  "9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP", // Orca v2
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter v6
  "JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB", // Jupiter v4
  "jupoNjAxXgZ4rjzxzPMP4oxduvQsQtZzyknqvzYNrNu", // Jupiter limit order
  "PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY", // Phoenix
  "srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX", // OpenBook
  "2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c", // Lifinity v2
  "MoonCVVNZFSYkqNXP6bxHLPL6QQJiMagDL3qcqUQTrG", // Moonshot
  "6m2CDdhRgxpH4WjvdzxAYbGxwdGUz5MziiL5jek2kBma", // OKX DEX router
  "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH", // DFlow
  "T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT", // Titan
]);

export function isPlainOnly(programs: readonly string[] | undefined): boolean {
  return Boolean(programs && programs.length > 0 && programs.every((id) => PLAIN_PROGRAMS.has(id)));
}

export function hasKnownSwapProgram(programs: readonly string[] | undefined): boolean {
  return Boolean(programs?.some((id) => KNOWN_SWAP_PROGRAMS.has(id)));
}

/**
 * An unfamiliar program with no known AMM next to it needs a clearly paid amount, so a claim program that charges
 * a tip or opens an account is not read as a purchase.
 */
export const UNKNOWN_PROGRAM_SOL_MIN = 0.003;

/** Rent for a token account the wallet opened in the tx. Token-2022 accounts cost a little more than SPL ones. */
export const TOKEN_ACCOUNT_RENT_SOL = 0.002075;

export type TradeContext = {
  /** Every program id in the tx (top level and inner). Missing means "not known": the quote rule alone decides. */
  programs?: readonly string[];
  /** Network fee in SOL, only when this wallet paid it. */
  feeSol?: number;
  /** Rent in SOL for token accounts this wallet opened in the tx. */
  rentSol?: number;
};

function quoteDirection(changes: TokenChange[], solDelta: number | null, minSol: number): { out: boolean; inn: boolean } {
  const wrapped = changes.filter((change) => change.mint === WSOL_MINT).reduce((sum, change) => sum + change.delta, 0);
  const sol = (solDelta ?? 0) + wrapped;
  const stable = changes
    .filter((change) => isQuoteMint(change.mint) && change.mint !== WSOL_MINT)
    .reduce((sum, change) => sum + change.delta, 0);
  const out = sol < -minSol || stable < 0;
  const inn = sol > minSol || stable > 0;
  return { out, inn };
}

/** Native SOL change with the network fee and opened-account rent added back, only on the outgoing side. */
function nativeNet(solDelta: number | null, ctx?: TradeContext): number | null {
  if (solDelta == null) return null;
  if (solDelta >= 0) return solDelta;
  return Math.min(0, solDelta + (ctx?.feeSol ?? 0) + (ctx?.rentSol ?? 0));
}

/**
 * A trade needs a quote leg. A buy is a non-quote token coming in while SOL, WSOL or a stablecoin goes out,
 * net of the network fee and account rent. A sell is the reverse. A token that moves with no quote leg
 * (airdrop, spam drop, plain transfer, claim) is transfer_in / transfer_out, never a buy or sell.
 * A tx made only of System / Token / ATA / ComputeBudget / Memo programs cannot swap, so it is a transfer
 * even if SOL moved (OTC send, rent).
 */
export function classifyTrade(changes: TokenChange[], solDelta: number | null, ctx?: TradeContext): TradeClassification {
  const meaningful = changes.filter((change) => !isQuoteMint(change.mint) && change.delta !== 0);
  const incoming = meaningful.filter((change) => change.delta > 0).sort((a, b) => b.delta - a.delta);
  const outgoing = meaningful.filter((change) => change.delta < 0).sort((a, b) => a.delta - b.delta);
  const of = (side: Side, change: TokenChange): TradeClassification => ({
    side,
    mint: change.mint,
    tokenDelta: change.delta,
    decimals: change.decimals,
    solDelta,
  });
  const none: TradeClassification = { side: "unknown", mint: null, tokenDelta: null, decimals: null, solDelta };
  const quiet = (): TradeClassification => {
    if (incoming[0] && !outgoing[0]) return of("transfer_in", incoming[0]);
    if (outgoing[0] && !incoming[0]) return of("transfer_out", outgoing[0]);
    return none;
  };
  if (!incoming[0] && !outgoing[0]) return none;
  if (isPlainOnly(ctx?.programs)) return quiet();

  const minSol = ctx?.programs && !hasKnownSwapProgram(ctx.programs) && ctx.programs.length > 0 ? UNKNOWN_PROGRAM_SOL_MIN : SOL_FEE_NOISE;
  const quote = quoteDirection(changes, nativeNet(solDelta, ctx), minSol);
  if (incoming[0] && quote.out && !outgoing[0]) return of("buy", incoming[0]);
  if (outgoing[0] && quote.inn && !incoming[0]) return of("sell", outgoing[0]);
  if (incoming[0] && outgoing[0]) {
    // Two non-quote tokens: the quote leg decides which one is the trade.
    if (quote.out && !quote.inn) return of("buy", incoming[0]);
    if (quote.inn && !quote.out) return of("sell", outgoing[0]);
    return none;
  }
  return quiet();
}

export function trimRaw(tx: HeliusLike): unknown {
  return {
    type: tx.type ?? null,
    source: tx.source ?? null,
    description: typeof tx.description === "string" ? tx.description.slice(0, 280) : null,
    feePayer: tx.feePayer ?? null,
    transactionError: tx.transactionError ?? null,
    programs: extractPrograms(tx).slice(0, 24),
    tokenTransfers: (tx.tokenTransfers ?? []).slice(0, 16),
  };
}

export function normalizeHelius(tx: HeliusLike, watched: ReadonlySet<string>): NormalizedEvent | null {
  if (!tx.signature) return null;
  const wallet = resolveWatchedWallet(tx, watched) ?? tx.feePayer ?? "unknown";
  const programs = extractPrograms(tx);
  const trade = classifyTrade(tokenChangesForWallet(tx, wallet), solDeltaForWallet(tx, wallet), {
    programs,
    feeSol: tx.feePayer === wallet && typeof tx.fee === "number" ? tx.fee / 1_000_000_000 : 0,
  });
  const err = Boolean(tx.transactionError);
  return {
    signature: tx.signature,
    slot: tx.slot ?? null,
    blockTime: tx.timestamp ? new Date(tx.timestamp * 1000) : null,
    err,
    programs,
    source: tx.source ?? null,
    wallet,
    mint: err ? trade.mint : trade.mint,
    side: err ? trade.side : trade.side,
    solDelta: trade.solDelta,
    tokenDelta: trade.tokenDelta,
    decimals: trade.decimals,
    venue: venueFromPrograms(programs, tx.source),
    raw: trimRaw(tx),
  };
}

export function shouldDiscoverToken(event: Pick<NormalizedEvent, "err" | "side" | "mint" | "wallet">, watched: ReadonlySet<string>): boolean {
  return !event.err && isTradeSide(event.side) && Boolean(event.mint) && watched.has(event.wallet);
}

export function coerceWebhookBody(body: unknown): HeliusLike[] {
  if (Array.isArray(body)) return body.filter((item) => item && typeof item === "object") as HeliusLike[];
  if (!body || typeof body !== "object") return [];
  const record = body as { transactions?: unknown; signature?: string };
  if (Array.isArray(record.transactions)) {
    return record.transactions.filter((item) => item && typeof item === "object") as HeliusLike[];
  }
  if (typeof record.signature === "string") return [record as HeliusLike];
  return [];
}

type RpcTokenAmount = {
  uiAmount?: number | null;
  uiAmountString?: string | null;
  amount?: string | null;
  decimals?: number | null;
};

type RpcTokenBal = {
  owner?: string;
  mint?: string;
  accountIndex?: number;
  uiTokenAmount?: RpcTokenAmount;
};

type RpcIx = { programId?: string; programIdIndex?: number };

export type RpcTransaction = {
  slot?: number;
  blockTime?: number | null;
  version?: number | "legacy";
  meta?: {
    err?: unknown;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: RpcTokenBal[];
    postTokenBalances?: RpcTokenBal[];
    loadedAddresses?: { writable?: string[]; readonly?: string[] };
    innerInstructions?: { instructions?: RpcIx[] }[];
    fee?: number;
  } | null;
  transaction?: {
    signatures?: string[];
    message?: {
      accountKeys?: ({ pubkey?: string } | string)[];
      instructions?: RpcIx[];
    };
  };
};

/** Solana returns this when a v0 transaction is fetched without maxSupportedTransactionVersion. */
export function isVersionedTxError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /maxSupportedTransactionVersion/i.test(message) || /transaction version/i.test(message);
}

/** uiAmount is often null on versioned jsonParsed responses. Fall back to the raw amount. */
export function uiTokenAmount(amount: RpcTokenAmount | null | undefined): number {
  if (!amount) return 0;
  if (typeof amount.uiAmount === "number" && Number.isFinite(amount.uiAmount)) return amount.uiAmount;
  if (typeof amount.uiAmountString === "string" && amount.uiAmountString.trim()) {
    const parsed = Number(amount.uiAmountString);
    if (Number.isFinite(parsed)) return parsed;
  }
  const raw = amount.amount == null ? Number.NaN : Number(amount.amount);
  const decimals = amount.decimals ?? 0;
  if (Number.isFinite(raw)) return raw / 10 ** decimals;
  return 0;
}

function pubkeyOf(key: { pubkey?: string } | string | undefined): string | null {
  if (!key) return null;
  return typeof key === "string" ? key : key.pubkey ?? null;
}

/**
 * Balance indexes follow static keys, then loaded writable, then loaded readonly.
 * jsonParsed sometimes already merges lookup-table keys into accountKeys.
 */
export function orderedAccountKeys(tx: RpcTransaction): string[] {
  const listed = (tx.transaction?.message?.accountKeys ?? [])
    .map((key) => pubkeyOf(key))
    .filter((key): key is string => Boolean(key));
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const have = new Set(listed);
  return [...listed, ...loaded.filter((key) => key && !have.has(key))];
}

function programIdsFromRpc(tx: RpcTransaction, keys: string[]): string[] {
  const ids: string[] = [];
  const push = (ix?: RpcIx) => {
    if (!ix) return;
    if (ix.programId) ids.push(ix.programId);
    else if (typeof ix.programIdIndex === "number" && keys[ix.programIdIndex]) ids.push(keys[ix.programIdIndex]!);
  };
  for (const ix of tx.transaction?.message?.instructions ?? []) push(ix);
  for (const inner of tx.meta?.innerInstructions ?? []) {
    for (const ix of inner.instructions ?? []) push(ix);
  }
  return [...new Set(ids)];
}

function balancesByMint(
  rows: RpcTokenBal[] | undefined,
  wallet: string,
  keys: string[],
): Map<string, { amount: number; decimals: number | null }> {
  const map = new Map<string, { amount: number; decimals: number | null }>();
  for (const row of rows ?? []) {
    const owner = row.owner ?? (typeof row.accountIndex === "number" ? keys[row.accountIndex] ?? null : null);
    if (owner !== wallet || !row.mint) continue;
    const decimals = row.uiTokenAmount?.decimals ?? null;
    const prev = map.get(row.mint);
    const amount = uiTokenAmount(row.uiTokenAmount);
    if (prev) {
      prev.amount += amount;
      if (prev.decimals == null) prev.decimals = decimals;
    } else {
      map.set(row.mint, { amount, decimals });
    }
  }
  return map;
}

export function normalizeRpc(tx: RpcTransaction, wallet: string, signature: string): NormalizedEvent | null {
  if (!tx || (!tx.meta && !tx.transaction)) return null;
  const keys = orderedAccountKeys(tx);
  const index = keys.indexOf(wallet);
  let solDelta: number | null = null;
  if (index >= 0 && tx.meta?.preBalances && tx.meta.postBalances) {
    const pre = tx.meta.preBalances[index] ?? 0;
    const post = tx.meta.postBalances[index] ?? 0;
    solDelta = (post - pre) / 1_000_000_000;
  }
  const pre = balancesByMint(tx.meta?.preTokenBalances, wallet, keys);
  const post = balancesByMint(tx.meta?.postTokenBalances, wallet, keys);
  const mints = new Set([...pre.keys(), ...post.keys()]);
  const changes: TokenChange[] = [];
  for (const mint of mints) {
    const before = pre.get(mint)?.amount ?? 0;
    const after = post.get(mint)?.amount ?? 0;
    changes.push({
      mint,
      delta: after - before,
      decimals: post.get(mint)?.decimals ?? pre.get(mint)?.decimals ?? null,
    });
  }
  const programs = programIdsFromRpc(tx, keys);
  // Fee and opened-account rent are not a payment for the token, so the classifier adds them back.
  const preIdx = new Set((tx.meta?.preTokenBalances ?? []).map((row) => row.accountIndex));
  const opened = (tx.meta?.postTokenBalances ?? []).filter(
    (row) => typeof row.accountIndex === "number" && !preIdx.has(row.accountIndex) && (row.owner ?? keys[row.accountIndex]) === wallet,
  ).length;
  const trade = classifyTrade(changes, solDelta, {
    programs,
    feeSol: index === 0 && typeof tx.meta?.fee === "number" ? tx.meta.fee / 1_000_000_000 : 0,
    rentSol: opened * TOKEN_ACCOUNT_RENT_SOL,
  });
  const tokenAfter =
    trade.mint == null ? null : post.has(trade.mint) ? post.get(trade.mint)!.amount : pre.has(trade.mint) ? 0 : null;
  return {
    signature,
    slot: tx.slot ?? null,
    blockTime: tx.blockTime ? new Date(tx.blockTime * 1000) : null,
    err: Boolean(tx.meta?.err),
    programs,
    source: null,
    wallet,
    mint: trade.mint,
    side: trade.side,
    solDelta: trade.solDelta,
    tokenDelta: trade.tokenDelta,
    decimals: trade.decimals,
    tokenAfter,
    venue: venueFromPrograms(programs),
    raw: { rpc: true, version: tx.version ?? null, account: keys[index] ?? null },
  };
}

export function applyExternalTrade(
  base: NormalizedEvent | null,
  trade: { mint: string; side: Side; solDelta: number | null; tokenDelta: number | null; source: string },
  wallet: string,
  signature: string,
): NormalizedEvent {
  const programs = base?.programs ?? [];
  return {
    signature,
    slot: base?.slot ?? null,
    blockTime: base?.blockTime ?? null,
    err: false,
    programs,
    source: trade.source,
    wallet,
    mint: trade.mint,
    side: trade.side,
    solDelta: trade.solDelta ?? base?.solDelta ?? null,
    tokenDelta: trade.tokenDelta ?? base?.tokenDelta ?? null,
    decimals: base?.decimals ?? null,
    tokenAfter: base?.mint===trade.mint?base?.tokenAfter:null,
    venue: venueFromPrograms(programs, trade.source),
    raw: base?.raw ?? { fallback: trade.source },
  };
}
