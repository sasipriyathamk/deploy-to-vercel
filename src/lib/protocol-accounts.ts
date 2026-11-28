/**
 * Token-account owners that are program PDAs, not traders. Their holdings are uncirculating
 * supply and must not count toward "top-10 holders".
 * - 5YxQFdt3…, 2aSWZ3QX…: PDAs of the Pump fee program (pfeeUxB6…). On Printr-launched
 *   tokens each holds ~47% of supply; counting them pushed stored top-10 past 100%.
 */
export const PROTOCOL_VAULT_OWNERS: ReadonlySet<string> = new Set([
  "5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD",
  "2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp",
]);

/** RugCheck knownAccounts entries that are pools / lockers (AMM, LOCKER, *POOL*). */
export function knownPoolAccounts(known: unknown): string[] {
  if (!known || typeof known !== "object" || Array.isArray(known)) return [];
  const out: string[] = [];
  for (const [addr, meta] of Object.entries(known as Record<string, unknown>)) {
    const type = String((meta as { type?: unknown } | null)?.type ?? "").toUpperCase();
    if (type === "AMM" || type === "LOCKER" || type.includes("POOL")) out.push(addr);
  }
  return out;
}
