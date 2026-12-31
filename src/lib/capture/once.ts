/**
 * Groups 9 + 10: launch bundle and funding trace from Helius RPC, run ONCE per token.
 * Uses plain RPC (getSignaturesForAddress, batched getTransaction, DAS getTokenAccounts),
 * because the Helius wallet/funded-by API answers 403 on our key. Hard call caps per token.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { providerFetch, RateLimitError, redactSecrets } from "@/lib/market";
import { rpcUrl } from "@/lib/budgets";
import type { Parsed } from "@/lib/capture/fields";

const envInt = (name: string, dflt: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && process.env[name]?.trim() ? Math.floor(n) : dflt;
};

export const ONCE_MAX_SIG_PAGES = 25;
export const ONCE_FIRST_TXS = 30;
export const ONCE_MAX_HOLDER_PAGES = 3;
export const ONCE_MAX_FUNDING_WALLETS = 6;
export const ONCE_DAILY_TOKENS = envInt("CAPTURE_HELIUS_TOKENS_PER_DAY", 100);
/**
 * Helius credit cost per call (helius.dev/docs/billing/credits, checked 2026-11-28): standard and
 * historical RPC (getSignaturesForAddress, getTransaction, getTokenSupply) = 1, DAS = 10,
 * Enhanced Transactions = 100. A JSON-RPC batch is billed per inner call.
 */
export const HELIUS_CREDIT_COST: Record<string, number> = { getTokenSupply: 1, getSignaturesForAddress: 1, getTransaction: 1, getTokenAccounts: 10 };
export const HELIUS_ENHANCED_CREDITS = 100;
/** Hard cap per token (trace stops gracefully and records "cap" reasons). */
export const ONCE_MAX_CREDITS_PER_TOKEN = envInt("CAPTURE_HELIUS_CREDITS_PER_TOKEN", 150);
/** Hard cap per capture tick (one cron kick). */
export const ONCE_MAX_CREDITS_PER_TICK = envInt("CAPTURE_HELIUS_CREDITS_PER_TICK", 450);
/** Capture's own daily Helius budget (estimated credits, rolling 24h). */
export const ONCE_DAILY_CREDITS = envInt("CAPTURE_HELIUS_CREDITS_PER_DAY", 8_000);
/**
 * Whole-key guard: Keel's normal polling + capture, estimated over the rolling 24h from provider_calls.
 * Default ≈ 1M credits/month ÷ 31 (free plan). Capture stops first so the pipeline keeps the remainder.
 */
export const KEY_DAILY_CREDIT_GUARD = envInt("KEEL_HELIUS_DAILY_CREDIT_GUARD", 32_000);
const LAUNCH_WINDOW_SLOTS = 2;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});

class OnceError extends Error {}

let calls = 0;
let credits = 0;
let creditCap = Number.POSITIVE_INFINITY;

export class OnceBudgetError extends Error {}

function costOf(body: unknown): number {
  const list = Array.isArray(body) ? body : [body];
  return list.reduce<number>((a, b) => a + (HELIUS_CREDIT_COST[String(rec(b).method ?? "")] ?? 1), 0);
}

/** True when the per-token credit cap still has room for `n` more credits. */
function canSpend(n: number): boolean {
  return credits + n <= creditCap;
}

async function rpcRaw(db: AppDb, body: unknown, timeoutMs = 12_000): Promise<unknown> {
  const cost = costOf(body);
  if (!canSpend(cost)) throw new OnceBudgetError(`per-token Helius credit cap (${creditCap})`);
  calls += 1;
  credits += cost;
  const res = await providerFetch(db, "rpc", rpcUrl(), {
    method: "POST",
    timeoutMs,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 429 || res.status === 402 || res.status === 403) {
    // Plan / credit limit or throttling: pause all capture Helius work, never hammer an exhausted key.
    await pauseHelius(db, res.status === 429 ? 15 : 360, `HTTP ${res.status}`);
    throw new OnceBudgetError(`budget: Helius HTTP ${res.status} (capture paused)`);
  }
  if (!res.ok) throw new OnceError(`RPC HTTP ${res.status}`);
  return res.json();
}

async function rpc<T>(db: AppDb, method: string, params: unknown): Promise<T> {
  const body = rec(await rpcRaw(db, { jsonrpc: "2.0", id: 1, method, params }));
  if (body.error) throw new OnceError(`${method}: ${String(rec(body.error).message ?? "RPC error").slice(0, 120)}`);
  return body.result as T;
}

async function batchTransactions(db: AppDb, signatures: string[]): Promise<Map<string, Rec>> {
  const out = new Map<string, Rec>();
  if (!signatures.length) return out;
  const payload = signatures.map((sig, i) => ({
    jsonrpc: "2.0",
    id: i,
    method: "getTransaction",
    params: [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
  }));
  const body = await rpcRaw(db, payload, 12_000);
  const rows = Array.isArray(body) ? (body as Rec[]) : [];
  for (const row of rows) {
    const id = Number(row.id);
    const sig = signatures[id];
    if (sig && row.result) out.set(sig, rec(row.result));
  }
  return out;
}

export type CompactTx = { sig: string; slot: number; payer: string | null; deltas: Record<string, number>; post: Record<string, number> };

function accountKeys(tx: Rec): string[] {
  const msg = rec(rec(tx.transaction).message);
  const keys = Array.isArray(msg.accountKeys) ? msg.accountKeys : [];
  return keys.map((k) => (typeof k === "string" ? k : String(rec(k).pubkey ?? "")));
}

/** Token balance change per owner for `mint` in one parsed transaction (raw units). */
export function compactTx(sig: string, tx: Rec, mint: string): CompactTx {
  const meta = rec(tx.meta);
  const pre = Array.isArray(meta.preTokenBalances) ? (meta.preTokenBalances as Rec[]) : [];
  const post = Array.isArray(meta.postTokenBalances) ? (meta.postTokenBalances as Rec[]) : [];
  const amt = (b: Rec) => Number(rec(b.uiTokenAmount).amount ?? 0) || 0;
  const deltas: Record<string, number> = {};
  const postBy: Record<string, number> = {};
  for (const b of post) {
    if (b.mint !== mint) continue;
    const owner = String(b.owner ?? "");
    if (!owner) continue;
    deltas[owner] = (deltas[owner] ?? 0) + amt(b);
    postBy[owner] = (postBy[owner] ?? 0) + amt(b);
  }
  for (const b of pre) {
    if (b.mint !== mint) continue;
    const owner = String(b.owner ?? "");
    if (!owner) continue;
    deltas[owner] = (deltas[owner] ?? 0) - amt(b);
  }
  return { sig, slot: Number(tx.slot ?? 0) || 0, payer: accountKeys(tx)[0] ?? null, deltas, post: postBy };
}

export type LaunchAnalysis = {
  launchSlot: number | null;
  deployer: string | null;
  windowBuyers: { owner: string; amount: number }[];
  earlyBuyers: { owner: string; amount: number }[];
};

/** Launch window = creation slot + 2 slots. Pool/curve accounts (≥40% of supply after a tx, or known pools) are excluded. */
export function analyzeLaunch(txs: CompactTx[], supplyRaw: number, poolSet: Set<string>): LaunchAnalysis {
  const ordered = [...txs].sort((a, b) => a.slot - b.slot);
  if (!ordered.length) return { launchSlot: null, deployer: null, windowBuyers: [], earlyBuyers: [] };
  const launchSlot = ordered[0]!.slot;
  const deployer = ordered[0]!.payer;
  const isPool = (owner: string, tx: CompactTx) => poolSet.has(owner) || (supplyRaw > 0 && (tx.post[owner] ?? 0) >= supplyRaw * 0.4);
  const window = new Map<string, number>();
  const early = new Map<string, number>();
  for (const tx of ordered) {
    for (const [owner, delta] of Object.entries(tx.deltas)) {
      if (delta <= 0 || isPool(owner, tx)) continue;
      early.set(owner, (early.get(owner) ?? 0) + delta);
      if (tx.slot <= launchSlot + LAUNCH_WINDOW_SLOTS) window.set(owner, (window.get(owner) ?? 0) + delta);
    }
  }
  const sort = (m: Map<string, number>) => [...m.entries()].map(([owner, amount]) => ({ owner, amount })).sort((a, b) => b.amount - a.amount);
  return { launchSlot, deployer, windowBuyers: sort(window), earlyBuyers: sort(early) };
}

export type FundingRow = { wallet: string; funder: string | null; note?: string };

export function funderOf(tx: Rec, wallet: string): string | null {
  const keys = accountKeys(tx);
  const payer = keys[0] ?? null;
  if (payer && payer !== wallet) return payer;
  const meta = rec(tx.meta);
  const pre = Array.isArray(meta.preBalances) ? (meta.preBalances as number[]) : [];
  const post = Array.isArray(meta.postBalances) ? (meta.postBalances as number[]) : [];
  let best: { k: string; drop: number } | null = null;
  keys.forEach((k, i) => {
    if (k === wallet) return;
    const drop = (pre[i] ?? 0) - (post[i] ?? 0);
    if (drop > 0 && (!best || drop > best.drop)) best = { k, drop };
  });
  return (best as { k: string; drop: number } | null)?.k ?? null;
}

export function summarizeFunding(rows: FundingRow[], deployer: string | null): Parsed {
  const traced = rows.filter((r) => r.funder);
  const groups = new Map<string, number>();
  for (const r of traced) groups.set(r.funder!, (groups.get(r.funder!) ?? 0) + 1);
  const shared = [...groups.values()].filter((n) => n >= 2);
  const deployerRow = deployer ? rows.find((r) => r.wallet === deployer) : undefined;
  return {
    deployer_funder: deployerRow?.funder ?? null,
    deployer_funder__why: deployer ? (deployerRow ? (deployerRow.funder ? undefined : deployerRow.note ?? "funder not found") : "deployer not traced") : "deployer unknown",
    traced_wallets: traced.length,
    shared_funder_groups: shared.length,
    largest_shared_funder: shared.length ? Math.max(...shared) : 0,
    funded_by_deployer: deployer ? traced.filter((r) => r.wallet !== deployer && r.funder === deployer).length : null,
  } as Parsed;
}

export type OnceInput = { mint: string; poolAddresses: string[]; deployerHint: string | null };
export type OnceOutput = { parsed: Parsed; raw: unknown; calls: number; credits: number; partialReason: string | null };

export async function runOnceTrace(db: AppDb, input: OnceInput, deadline: number, maxCredits = ONCE_MAX_CREDITS_PER_TOKEN): Promise<OnceOutput> {
  calls = 0;
  credits = 0;
  creditCap = Math.max(1, maxCredits);
  const { mint } = input;
  const poolSet = new Set(input.poolAddresses.filter(Boolean));
  const parsed: Parsed = {};
  const notes: string[] = [];
  const timeLeft = () => deadline - Date.now();

  const supply = rec(await rpc<Rec>(db, "getTokenSupply", [mint]));
  const supplyRaw = Number(rec(supply.value).amount ?? 0) || 0;

  // 1) Walk the mint's signatures back to its first transaction (capped).
  let before: string | undefined;
  type Sig = { signature: string; slot: number; err: unknown };
  let all: Sig[] = [];
  let prev: Sig[] = [];
  let reachedStart = false;
  // Reserve room for the oldest-tx batch, one holder page and a small funding trace.
  const reserve = ONCE_FIRST_TXS + 10 + 2 * ONCE_MAX_FUNDING_WALLETS;
  for (let page = 0; page < ONCE_MAX_SIG_PAGES && timeLeft() > 8_000 && canSpend(1 + reserve); page += 1) {
    const rows = await rpc<Sig[]>(db, "getSignaturesForAddress", [mint, { limit: 1000, ...(before ? { before } : {}) }]);
    const list = Array.isArray(rows) ? rows : [];
    // Oldest signatures sit at the end of the last page; keep the page before it too.
    all = [...prev.slice(-ONCE_FIRST_TXS), ...list];
    prev = list;
    if (list.length < 1000) {
      reachedStart = true;
      break;
    }
    before = list[list.length - 1]!.signature;
  }
  let launch: LaunchAnalysis | null = null;
  let compact: CompactTx[] = [];
  if (!reachedStart) {
    notes.push(`launch: history deeper than the capped walk (${ONCE_MAX_SIG_PAGES}k txs / credit cap) or out of time`);
    for (const k of ["launch_slot", "launch_window_supply_pct", "launch_bundle_wallets", "launch_bundle_held_pct", "early_buyers", "early_buyers_retained", "early_buyers_held_pct"]) {
      parsed[`${k}__why`] = `history deeper than ${ONCE_MAX_SIG_PAGES * 1000} txs when traced (cap)`;
    }
  } else {
    const oldest = all.filter((s) => s.err == null).slice(-ONCE_FIRST_TXS).map((s) => s.signature);
    const txs = canSpend(oldest.length) ? await batchTransactions(db, oldest) : new Map<string, Rec>();
    if (!txs.size && oldest.length) notes.push("launch txs skipped (per-token credit cap)");
    compact = oldest.filter((s) => txs.has(s)).map((s) => compactTx(s, txs.get(s)!, mint));
    launch = analyzeLaunch(compact, supplyRaw, poolSet);
  }

  // 2) Holders now (DAS), for retention + top holders to trace.
  const holders = new Map<string, number>();
  let holdersComplete = false;
  for (let page = 1; page <= ONCE_MAX_HOLDER_PAGES && timeLeft() > 6_000 && canSpend(10); page += 1) {
    const res = rec(await rpc<Rec>(db, "getTokenAccounts", { mint, limit: 1000, page }));
    const accounts = Array.isArray(res.token_accounts) ? (res.token_accounts as Rec[]) : [];
    for (const a of accounts) {
      const owner = String(a.owner ?? "");
      if (owner) holders.set(owner, (holders.get(owner) ?? 0) + (Number(a.amount ?? 0) || 0));
    }
    if (accounts.length < 1000) {
      holdersComplete = true;
      break;
    }
  }
  const heldNow = (owner: string): number | null => (holders.has(owner) ? holders.get(owner)! : holdersComplete ? 0 : null);
  const pct = (n: number) => (supplyRaw > 0 ? Math.round((n / supplyRaw) * 100_000) / 1000 : null);

  if (launch) {
    const windowTotal = launch.windowBuyers.reduce((a, b) => a + b.amount, 0);
    parsed.launch_slot = launch.launchSlot;
    parsed.launch_window_supply_pct = pct(windowTotal);
    parsed.launch_bundle_wallets = launch.windowBuyers.length;
    parsed.early_buyers = launch.earlyBuyers.length;
    const known = (list: { owner: string }[]) => list.map((b) => heldNow(b.owner));
    const windowHeld = known(launch.windowBuyers);
    if (windowHeld.every((v) => v != null)) parsed.launch_bundle_held_pct = pct(windowHeld.reduce<number>((a, b) => a + (b ?? 0), 0));
    else parsed.launch_bundle_held_pct__why = `holder list > ${ONCE_MAX_HOLDER_PAGES}k accounts (cap)`;
    const earlyHeld = known(launch.earlyBuyers);
    if (earlyHeld.every((v) => v != null)) {
      const still = earlyHeld.filter((v) => (v ?? 0) > 0).length;
      parsed.early_buyers_retained = `${still}/${launch.earlyBuyers.length}`;
      parsed.early_buyers_held_pct = pct(earlyHeld.reduce<number>((a, b) => a + (b ?? 0), 0));
    } else {
      parsed.early_buyers_retained__why = `holder list > ${ONCE_MAX_HOLDER_PAGES}k accounts (cap)`;
      parsed.early_buyers_held_pct__why = parsed.early_buyers_retained__why;
    }
  }

  // 3) Funding trace: deployer, top launch buyers, top holders now (excluding pools).
  const deployer = launch?.deployer ?? input.deployerHint;
  const topHolders = [...holders.entries()]
    .filter(([owner, amount]) => !poolSet.has(owner) && !(supplyRaw > 0 && amount >= supplyRaw * 0.3))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([owner]) => owner);
  const wallets = [...new Set([deployer, ...(launch?.windowBuyers.slice(0, 3).map((b) => b.owner) ?? []), ...topHolders].filter((w): w is string => Boolean(w)))].slice(0, ONCE_MAX_FUNDING_WALLETS);
  const funding: FundingRow[] = [];
  const firstSig = new Map<string, string>();
  for (const w of wallets) {
    if (timeLeft() < 5_000) {
      funding.push({ wallet: w, funder: null, note: "out of time" });
      continue;
    }
    if (!canSpend(2)) {
      funding.push({ wallet: w, funder: null, note: "per-token Helius credit cap" });
      continue;
    }
    const sigs = await rpc<{ signature: string }[]>(db, "getSignaturesForAddress", [w, { limit: 1000 }]);
    const list = Array.isArray(sigs) ? sigs : [];
    if (list.length >= 1000) funding.push({ wallet: w, funder: null, note: "busy wallet (1000+ txs, not traced)" });
    else if (list.length) firstSig.set(w, list[list.length - 1]!.signature);
    else funding.push({ wallet: w, funder: null, note: "no history" });
  }
  if (firstSig.size) {
    const txs = await batchTransactions(db, [...firstSig.values()]);
    for (const [w, sig] of firstSig) {
      const tx = txs.get(sig);
      funding.push({ wallet: w, funder: tx ? funderOf(tx, w) : null, note: tx ? undefined : "first tx unavailable" });
    }
  }
  Object.assign(parsed, summarizeFunding(funding, deployer ?? null));
  if (!deployer) parsed.deployer_funder__why = "deployer unknown";

  const raw = {
    supplyRaw,
    reachedStart,
    sigPagesWalked: reachedStart ? undefined : ONCE_MAX_SIG_PAGES,
    firstTxs: compact.slice(0, ONCE_FIRST_TXS).map((t) => ({ sig: t.sig, slot: t.slot, payer: t.payer, deltas: t.deltas })),
    windowBuyers: launch?.windowBuyers.slice(0, 20),
    holdersComplete,
    holderAccounts: holders.size,
    topHoldersNow: [...holders.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20),
    funding,
  };
  return { parsed, raw, calls, credits, partialReason: notes.length ? notes.join("; ") : null };
}

async function pauseHelius(db: AppDb, minutes: number, why: string): Promise<void> {
  await db.execute(sql`INSERT INTO capture_state (k, v, updated_at) VALUES ('helius_paused_until', ${why}, now() + (${minutes} * interval '1 minute'))
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = GREATEST(capture_state.updated_at, EXCLUDED.updated_at)`);
}

export type HeliusBudget = { ok: boolean; reason: string | null; captureCredits: number; keyCredits: number; tokens: number };

/** Rolling-24h Helius budget check: capture's own credits, the whole key's estimate, token count and any pause. */
export async function heliusBudget(db: AppDb): Promise<HeliusBudget> {
  // Window = rolling 24h, but never before the current key went live (capture_state 'helius_key_since'),
  // so a swapped-in key isn't charged for the old key's usage.
  const r = asRows<{ cap_credits: unknown; tokens: unknown; enhanced: unknown; rpc: unknown; paused: unknown; pause_why: unknown }>(await db.execute(sql`
    WITH w AS (SELECT GREATEST(now() - interval '24 hours', COALESCE((SELECT updated_at FROM capture_state WHERE k = 'helius_key_since'), '-infinity'::timestamptz)) AS since)
    SELECT
      (SELECT COALESCE(sum(credits), 0)::int FROM capture_once WHERE COALESCE(captured_at, created_at) >= now() - interval '24 hours' AND credits > 0) AS cap_credits,
      (SELECT count(*)::int FROM capture_once WHERE captured_at >= now() - interval '24 hours' OR (status IN ('error','final') AND created_at >= now() - interval '24 hours' AND credits > 0)) AS tokens,
      (SELECT count(*)::int FROM provider_calls, w WHERE provider = 'helius' AND created_at >= w.since) AS enhanced,
      (SELECT count(*)::int FROM provider_calls, w WHERE provider = 'rpc' AND created_at >= w.since) AS rpc,
      (SELECT updated_at > now() FROM capture_state WHERE k = 'helius_paused_until') AS paused,
      (SELECT v FROM capture_state WHERE k = 'helius_paused_until') AS pause_why`))[0];
  if(!r || [r.cap_credits,r.tokens,r.enhanced,r.rpc].some(v=>v==null||!Number.isSafeInteger(Number(v))||Number(v)<0))
    return {ok:false,reason:"budget: missing or malformed Helius evidence",captureCredits:0,keyCredits:0,tokens:0};
  const captureCredits = Number(r.cap_credits);
  const tokens = Number(r?.tokens ?? 0) || 0;
  // provider_calls already includes capture's rpc requests (counted at 1); add capture's estimate on top (over-count on purpose).
  const keyCredits = (Number(r?.enhanced ?? 0) || 0) * HELIUS_ENHANCED_CREDITS + (Number(r?.rpc ?? 0) || 0) + captureCredits;
  let reason: string | null = null;
  if (r?.paused === true) reason = `budget: Helius paused after ${String(r.pause_why ?? "limit")}`;
  else if (tokens >= ONCE_DAILY_TOKENS) reason = `budget: daily Helius trace cap (${tokens}/${ONCE_DAILY_TOKENS} tokens)`;
  else if (captureCredits + ONCE_MAX_CREDITS_PER_TOKEN > ONCE_DAILY_CREDITS) reason = `budget: capture Helius credits (${captureCredits}/${ONCE_DAILY_CREDITS} per 24h)`;
  else if (keyCredits + ONCE_MAX_CREDITS_PER_TOKEN > KEY_DAILY_CREDIT_GUARD) reason = `budget: key-wide Helius guard (~${keyCredits}/${KEY_DAILY_CREDIT_GUARD} credits per 24h)`;
  return { ok: reason == null, reason, captureCredits, keyCredits, tokens };
}

/** Strip live credit/token counters so queued capture_once rows aren't rewritten every tick. */
export function stableBudgetReason(reason: string | null): string {
  if (!reason) return "budget: Helius guard active";
  return reason.replace(/\s*\([^)]*\)\s*$/, "").trim() || "budget: Helius guard active";
}

/** Claim and run once-traces. Lock tokens first. Daily token cap protects the Helius plan. */
export type OnceStep = { ran: number; done: number; errors: number; mints: string[]; note?: string };

export async function runOnceStep(db: AppDb, deadline: number, limit = 3, onlyMint?: string): Promise<OnceStep> {
  const out: OnceStep = { ran: 0, done: 0, errors: 0, mints: [] };
  if (!process.env.HELIUS_API_KEY?.trim() && !/helius/i.test(rpcUrl())) return { ...out, note: "no Helius key" };
  const budget = await heliusBudget(db);
  if (!budget.ok) {
    // Record why waiting traces are not running; they stay queued and resume when budget frees up.
    // Use a stable reason string + IS DISTINCT FROM so fluctuating credit counters don't rewrite all ~14.5k rows every tick.
    const rowReason = stableBudgetReason(budget.reason);
    await db.execute(sql`UPDATE capture_once SET reason = ${rowReason} WHERE status IN ('pending', 'error') AND (reason IS NULL OR reason LIKE 'budget:%') AND reason IS DISTINCT FROM ${rowReason}`);
    return { ...out, note: budget.reason ?? "budget" };
  }
  const used = budget.tokens;
  const tickCap = Math.min(ONCE_MAX_CREDITS_PER_TICK, ONCE_DAILY_CREDITS - budget.captureCredits, KEY_DAILY_CREDIT_GUARD - budget.keyCredits);
  let tickSpent = 0;
  const claimed = asRows<{ mint: string; attempts: number }>(await db.execute(sql`
    UPDATE capture_once o SET status = 'running', lease_until = now() + interval '150 seconds', attempts = o.attempts + 1
    WHERE o.mint IN (
      SELECT q.mint FROM capture_once q
      LEFT JOIN conf80_locks c ON c.mint = q.mint
      WHERE (q.status IN ('pending', 'error') OR (q.status = 'running' AND q.lease_until < now()))
        AND q.next_attempt_at <= now()
        AND (${onlyMint ?? null}::text IS NULL OR q.mint = ${onlyMint ?? null}::text)
      ORDER BY (c.mint IS NOT NULL) DESC, q.created_at DESC
      LIMIT ${Math.min(limit, ONCE_DAILY_TOKENS - used)}
      FOR UPDATE OF q SKIP LOCKED
    )
    RETURNING o.mint, o.attempts`));
  for (const row of claimed) {
    if (deadline - Date.now() < 15_000 || tickSpent + 40 > tickCap) {
      await db.execute(sql`UPDATE capture_once SET status = 'pending', lease_until = NULL, attempts = GREATEST(0, attempts - 1) WHERE mint = ${row.mint}`);
      continue;
    }
    out.ran += 1;
    out.mints.push(row.mint);
    const hintRows = asRows<{ pool: unknown; dev: unknown; creator: unknown }>(await db.execute(sql`
      SELECT fields->'pool_address' AS pool, fields->'dev_wallet'->>'v' AS dev, fields->'creator'->>'v' AS creator
      FROM capture_snapshots WHERE mint = ${row.mint} AND fields IS NOT NULL ORDER BY created_at DESC LIMIT 3`));
    const pools: string[] = [];
    let dev: string | null = null;
    for (const h of hintRows) {
      const p = rec(typeof h.pool === "string" ? JSON.parse(h.pool) : h.pool);
      if (typeof p.v === "string") pools.push(p.v);
      for (const v of Object.values(rec(p.alt))) if (typeof v === "string") pools.push(v);
      dev = dev ?? (typeof h.dev === "string" ? h.dev : typeof h.creator === "string" ? h.creator : null);
    }
    try {
      const res = await runOnceTrace(db, { mint: row.mint, poolAddresses: pools, deployerHint: dev }, Math.min(deadline - 3_000, Date.now() + 45_000), Math.min(ONCE_MAX_CREDITS_PER_TOKEN, tickCap - tickSpent));
      tickSpent += res.credits;
      await db.execute(sql`UPDATE capture_once SET status = 'done', lease_until = NULL, captured_at = now(), calls = calls + ${res.calls}, credits = credits + ${res.credits},
        reason = ${res.partialReason}, parsed = ${JSON.stringify(res.parsed)}::jsonb, raw = ${JSON.stringify(res.raw)}::jsonb WHERE mint = ${row.mint}`);
      out.done += 1;
    } catch (error) {
      tickSpent += credits;
      const budgetStop = error instanceof OnceBudgetError && error.message.startsWith("budget:");
      const rate = error instanceof RateLimitError || budgetStop;
      const reason = error instanceof RateLimitError ? `Helius ${error.reason} limit` : redactSecrets(error instanceof Error ? error.message : "trace failed").slice(0, 200);
      const final = !rate && row.attempts >= 3;
      const delayMin = budgetStop ? 30 : rate ? 2 : [5, 20, 60][Math.min(2, row.attempts - 1)]!;
      await db.execute(sql`UPDATE capture_once SET status = ${final ? "final" : "error"}, lease_until = NULL, calls = calls + ${calls}, credits = credits + ${credits},
        attempts = CASE WHEN ${rate} THEN GREATEST(0, attempts - 1) ELSE attempts END,
        reason = ${reason}, next_attempt_at = now() + (${delayMin} * interval '1 minute') WHERE mint = ${row.mint}`);
      out.errors += 1;
      if (rate) break;
    }
  }
  return out;
}
