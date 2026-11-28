import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { walletRows } from "@/lib/db/repo";
import { HttpError } from "@/lib/http";
import { getSignatures } from "@/lib/market";
import { presentWallet } from "@/lib/present";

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

export async function addTrackedWallets(db: AppDb, input: { address?: unknown; addresses?: unknown; label?: unknown }) {
  const raw = parseWalletInputs(input);
  if (!raw.length) throw new HttpError(400, "Enter a Solana wallet address.");
  const added: ReturnType<typeof presentWallet>[] = [];
  const existing: ReturnType<typeof presentWallet>[] = [];
  const errors: { address: string; error: string }[] = [];
  for (const item of raw) {
    try {
      const result = await addTrackedWallet(db, { address: item, label: raw.length === 1 ? input.label : input.label });
      if (result.wallet) added.push(result.wallet as ReturnType<typeof presentWallet>);
    } catch (error) {
      const message = error instanceof HttpError ? error.message : "Couldn’t add this wallet.";
      if (error instanceof HttpError && error.status === 409 && error.extra?.wallet) {
        existing.push(error.extra.wallet as ReturnType<typeof presentWallet>);
      }
      errors.push({ address: item, error: message });
    }
  }
  if (!added.length) {
    if (existing.length === 1 && raw.length === 1) {
      throw new HttpError(409, "Already tracking this wallet. You can update its name.", {
        existing: true,
        wallet: existing[0],
      });
    }
    const first = errors[0]?.error ?? "Couldn’t add this wallet.";
    const status = first.includes("Already tracking") ? 409 : first.includes("park") ? 502 : 400;
    const extra = existing.length ? { existing: true, wallet: existing[0], wallets: existing } : undefined;
    throw new HttpError(status, errors.length === 1 ? first : `${errors.length} wallets couldn’t be added. ${first}`, extra);
  }
  return {
    wallet: added[0] ?? null,
    wallets: added,
    added: added.length,
    existing,
    errors,
    parked: added.filter((wallet) => wallet.parked).length,
  };
}
