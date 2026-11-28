import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { walletRows } from "@/lib/db/repo";
import { HttpError } from "@/lib/http";
import { getSignatures } from "@/lib/market";
import { presentWallet } from "@/lib/present";
import { poolMap } from "@/lib/logic/poll-guard";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Solana addresses are 32-byte ed25519 public keys encoded as base58 (typically 32–44 chars). */
export function isSolanaAddress(value: string): boolean {
  const address = value.trim();
  if (!BASE58.test(address)) return false;
  try {
    return decodeBase58(address).length === 32;
  } catch {
    return false;
  }
}

function decodeBase58(input: string): Uint8Array {
  const bytes = [0];
  for (const ch of input) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0) throw new Error("invalid base58");
    let carry = value;
    for (let i = 0; i < bytes.length; i++) {
      const n = bytes[i]! * 58 + carry;
      bytes[i] = n & 0xff;
      carry = n >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  for (const ch of input) {
    if (ch !== "1") break;
    zeros += 1;
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i]!;
  return out;
}

export function normalizeAddress(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "Enter a Solana wallet address.");
  const address = value.trim();
  if (!address) throw new HttpError(400, "Enter a Solana wallet address.");
  if (!isSolanaAddress(address)) throw new HttpError(400, "That doesn’t look like a Solana address.");
  return address;
}

export function normalizeLabel(value: unknown, fallback: string): string {
  if (value == null) return fallback;
  if (typeof value !== "string") throw new HttpError(400, "Label must be text.");
  const label = value.trim().slice(0, 64);
  return label || fallback;
}

/** New tracked wallets, and name edits, must have a non-empty name. */
export function requireLabel(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "Name this wallet before adding it.");
  }
  return value.trim().slice(0, 64);
}

/** Split a paste of one or many addresses (newlines, commas, or spaces). */
export function parseWalletInputs(input: { address?: unknown; addresses?: unknown }): string[] {
  const chunks: string[] = [];
  const take = (value: unknown) => {
    if (typeof value === "string") chunks.push(value);
    else if (Array.isArray(value)) value.forEach(take);
  };
  take(input.addresses);
  take(input.address);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    for (const part of chunk.split(/[\s,;]+/)) {
      const address = part.trim();
      if (!address || seen.has(address)) continue;
      seen.add(address);
      out.push(address);
    }
  }
  return out;
}



export type WalletPasteRow = {
  line: number;
  raw: string;
  address?: string;
  label?: string;
  error?: string;
};

/**
 * Parse a bulk paste: one wallet per line as `address,name` (comma, tab, or semicolon).
 * A bare address is kept as a name-required error. Duplicate addresses in the paste are
 * merged (whitespace trimmed; Solana addresses are case-sensitive). A fallback name is
 * used only for a single bare address (the form's name field).
 */
export function parseWalletPaste(text: string, fallbackLabel?: string): WalletPasteRow[] {
  const fallback = typeof fallbackLabel === "string" ? fallbackLabel.trim().slice(0, 64) : "";
  const rows: WalletPasteRow[] = [];
  const seen = new Map<string, number>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    if (!raw.trim()) continue;
    const trimmed = raw.trim();
    const split = trimmed.match(/^(\S+)\s*[,;\t]\s*(.*)$/) ?? trimmed.match(/^(\S+)(?:\s+(.+))?$/);
    const addressRaw = (split?.[1] ?? trimmed).trim();
    let label = (split?.[2] ?? "").trim().slice(0, 64);
    let address: string | undefined;
    try {
      address = normalizeAddress(addressRaw);
    } catch {
      rows.push({ line: i + 1, raw: trimmed, address: addressRaw || undefined, label: label || undefined, error: "That doesn’t look like a Solana address." });
      continue;
    }
    const prev = seen.get(address);
    if (prev != null) {
      if (label) rows[prev]!.label = label;
      if (label && rows[prev]!.error === "Name this wallet before adding it.") delete rows[prev]!.error;
      continue;
    }
    const row: WalletPasteRow = { line: i + 1, raw: trimmed, address, label: label || undefined };
    if (!label) row.error = "Name this wallet before adding it.";
    seen.set(address, rows.length);
    rows.push(row);
  }
  // The form's name field applies only when the paste is a single wallet with no name on the line.
  if (fallback && rows.length === 1 && rows[0]!.address && !rows[0]!.label) {
    rows[0]!.label = fallback;
    if (rows[0]!.error === "Name this wallet before adding it.") delete rows[0]!.error;
  }
  return rows;
}

export async function listTrackedWallets(db: AppDb) {
  const rows = (await walletRows(db)).map(presentWallet);
  return { wallets: rows, total: rows.length, enabled: rows.filter((w) => w.enabled).length };
}

/** Latest signature on the wallet, or null if it has no history yet. */
export async function tipSignature(db: AppDb, address: string): Promise<string | null> {
  const rows = await getSignatures(db, address, null, null, 1);
  const sig = rows[0]?.signature;
  return typeof sig === "string" && sig.length > 0 ? sig : null;
}

export async function addTrackedWallet(db: AppDb, input: { address?: unknown; label?: unknown }) {
  const address = normalizeAddress(input.address);
  const existing = (await walletRows(db)).find((w) => String(w.address) === address);
  if (existing) {
    throw new HttpError(409, "Already tracking this wallet. You can update its name.", {
      existing: true,
      wallet: presentWallet(existing),
    });
  }

  const label = requireLabel(input.label);
  let tip: string | null = null;
  try {
    tip = await tipSignature(db, address);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "RPC error";
    throw new HttpError(502, `Couldn’t park this wallet at the chain tip (${detail}).`);
  }
  await db.execute(sql`
    INSERT INTO wallets (address, label, enabled, last_signature, resume_before, created_at)
    VALUES (${address}, ${label}, true, ${tip}, NULL, now())
  `);
  const row = (await walletRows(db)).find((w) => String(w.address) === address);
  return { wallet: row ? presentWallet(row) : { address, label, enabled: true, parked: Boolean(tip) }, parked: Boolean(tip) };
}

export async function patchTrackedWallet(db: AppDb, input: { address?: unknown; enabled?: unknown; label?: unknown }) {
  const address = normalizeAddress(input.address);
  const existing = asRows<{ address: string }>(
    await db.execute(sql`SELECT address FROM wallets WHERE address = ${address}`),
  );
  if (!existing.length) throw new HttpError(404, "Wallet not found.");
  if (typeof input.enabled === "boolean") {
    await db.execute(sql`UPDATE wallets SET enabled = ${input.enabled} WHERE address = ${address}`);
  }
  if (input.label !== undefined) {
    const label = requireLabel(input.label);
    await db.execute(sql`UPDATE wallets SET label = ${label} WHERE address = ${address}`);
    await relabelMultiIntel(db, address, label);
  }
  const row = (await walletRows(db)).find((w) => String(w.address) === address);
  return { wallet: row ? presentWallet(row) : null };
}

/** Keep Multi Intel board labels in sync when a tracked wallet is renamed. */
export async function relabelMultiIntel(db: AppDb, address: string, label: string): Promise<void> {
  await db.execute(sql`
    UPDATE multi_intel SET
      wallets = (
        SELECT jsonb_agg(
          CASE WHEN e->>'address' = ${address}
            THEN e || jsonb_build_object('label', ${label}::text)
            ELSE e
          END
        )
        FROM jsonb_array_elements(wallets) e
      ),
      updated_at = now()
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(wallets) e WHERE e->>'address' = ${address}
    )
  `);
}

export async function removeTrackedWallet(db: AppDb, addressRaw: unknown) {
  const address = normalizeAddress(addressRaw);
  const result = asRows<{ address: string }>(
    await db.execute(sql`DELETE FROM wallets WHERE address = ${address} RETURNING address`),
  );
  if (!result.length) throw new HttpError(404, "Wallet not found.");
  return { removed: address };
}

export type WalletAddResult = {
  line: number;
  address?: string;
  label?: string;
  status: "added" | "existing" | "error";
  error?: string;
  wallet?: ReturnType<typeof presentWallet>;
};

const TIP_CONCURRENCY = 5;

export async function addTrackedWallets(db: AppDb, input: { address?: unknown; addresses?: unknown; label?: unknown }) {
  const chunks: string[] = [];
  const take = (value: unknown) => {
    if (typeof value === "string" && value.trim()) chunks.push(value);
    else if (Array.isArray(value)) value.forEach(take);
  };
  take(input.address);
  take(input.addresses);
  const text = chunks.join("\n");
  const fallback = typeof input.label === "string" ? input.label : undefined;
  const rows = parseWalletPaste(text, fallback);
  if (!rows.length) throw new HttpError(400, "Enter a Solana wallet address.");

  const due = rows.filter((r) => r.address && r.label && !r.error);
  const tips = new Map<string, string | null>();
  const tipErrors = new Map<string, string>();
  await poolMap(due, TIP_CONCURRENCY, async (row) => {
    const address = row.address!;
    const already = (await walletRows(db)).some((w) => String(w.address) === address);
    if (already) return;
    try {
      tips.set(address, await tipSignature(db, address));
    } catch (error) {
      const detail = error instanceof Error ? error.message : "RPC error";
      tipErrors.set(address, `Couldn’t park this wallet at the chain tip (${detail}).`);
    }
  });

  const results: WalletAddResult[] = [];
  const added: ReturnType<typeof presentWallet>[] = [];
  const existing: ReturnType<typeof presentWallet>[] = [];
  const errors: { address: string; error: string }[] = [];

  for (const row of rows) {
    if (row.error || !row.address) {
      results.push({ line: row.line, address: row.address, label: row.label, status: "error", error: row.error ?? "Name this wallet before adding it." });
      errors.push({ address: row.address ?? row.raw, error: row.error ?? "Name this wallet before adding it." });
      continue;
    }
    if (tipErrors.has(row.address)) {
      const error = tipErrors.get(row.address)!;
      results.push({ line: row.line, address: row.address, label: row.label, status: "error", error });
      errors.push({ address: row.address, error });
      continue;
    }
    const already = (await walletRows(db)).find((w) => String(w.address) === row.address);
    if (already) {
      const wallet = presentWallet(already);
      results.push({ line: row.line, address: row.address, label: row.label, status: "existing", error: "Already tracking this wallet. You can update its name.", wallet });
      existing.push(wallet);
      errors.push({ address: row.address, error: "Already tracking this wallet. You can update its name." });
      continue;
    }
    const tip = tips.get(row.address) ?? null;
    await db.execute(sql`
      INSERT INTO wallets (address, label, enabled, last_signature, resume_before, created_at)
      VALUES (${row.address}, ${row.label}, true, ${tip}, NULL, now())
    `);
    const saved = (await walletRows(db)).find((w) => String(w.address) === row.address);
    const wallet = saved ? presentWallet(saved) : { address: row.address, label: row.label, enabled: true, parked: Boolean(tip) };
    added.push(wallet as ReturnType<typeof presentWallet>);
    results.push({ line: row.line, address: row.address, label: row.label, status: "added", wallet: wallet as ReturnType<typeof presentWallet> });
  }

  if (!added.length && existing.length === 1 && rows.length === 1) {
    throw new HttpError(409, "Already tracking this wallet. You can update its name.", {
      existing: true,
      wallet: existing[0],
      results,
    });
  }
  if (!added.length && !existing.length) {
    const first = errors[0]?.error ?? "Couldn’t add this wallet.";
    const status = first.includes("park") ? 502 : 400;
    throw new HttpError(status, errors.length === 1 ? first : `${errors.length} wallets couldn’t be added. ${first}`, { results });
  }
  return {
    wallet: added[0] ?? null,
    wallets: added,
    added: added.length,
    existing,
    errors,
    results,
    parked: added.filter((wallet) => wallet.parked).length,
  };
}
