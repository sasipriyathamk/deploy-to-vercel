/**
 * Dead pump.fun bonding-curve pairs (CRY-224). DexScreener /tokens/v1/solana/<mint> returns only ONE pair per mint,
 * and for some graduated tokens that pair is the frozen pumpfun curve pair (~$25K). /latest/dex/tokens returns every
 * pair. Once a token has graduated (a non-curve pool exists), the curve pair must not be used as its price.
 * Pure helpers, safe for the browser bundle.
 */
export type CurvePairLike = {
  dexId?: string;
  baseToken?: { address?: string };
  quoteToken?: { address?: string };
};

export function isPumpfunCurveDex(dexId: string | null | undefined): boolean {
  const id = (dexId ?? "").trim().toLowerCase();
  return id === "pumpfun" || id === "pump.fun";
}

const belongs = (p: CurvePairLike, mint: string) => p.baseToken?.address === mint || p.quoteToken?.address === mint;

/** The mint's pairs are all pump.fun curve pairs (at least one). */
export function onlyPumpfunCurve<T extends CurvePairLike>(mint: string, pairs: T[]): boolean {
  const mine = pairs.filter((p) => belongs(p, mint));
  return mine.length > 0 && mine.every((p) => isPumpfunCurveDex(p.dexId));
}

const hasCurvePair = <T extends CurvePairLike>(mint: string, pairs: T[]) => pairs.some((p) => belongs(p, mint) && isPumpfunCurveDex(p.dexId));

export function hasNonCurvePool<T extends CurvePairLike>(mint: string, pairs: T[]): boolean {
  return pairs.some((p) => belongs(p, mint) && !isPumpfunCurveDex(p.dexId));
}

/** Pairs from /latest/dex/tokens ({ pairs: [...] }) or /tokens/v1 (array). */
export function latestPairList<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const pairs = (body as { pairs?: unknown } | null)?.pairs;
  return Array.isArray(pairs) ? (pairs.filter(Boolean) as T[]) : [];
}

/**
 * Replace each mint's curve-only answer with the full pair list from /latest/dex/tokens when that list shows a
 * non-curve pool (graduated). `latest === null` means the /latest read failed: then a curve-only answer for a mint in
 * `graduated` is dropped, so the caller's fallback chain (Jupiter / GMGN) prices it instead of the dead curve.
 * Mints whose answer already has a non-curve pair, and tokens still on the curve, are left unchanged.
 */
export function replaceDeadCurvePairs<T extends CurvePairLike>(
  mints: string[],
  pairs: T[],
  latest: T[] | null,
  graduated: Set<string> = new Set(),
): T[] {
  let out = pairs;
  for (const mint of mints) {
    if (!onlyPumpfunCurve(mint, out)) continue;
    if (latest && hasNonCurvePool(mint, latest)) {
      out = [...out.filter((p) => !belongs(p, mint)), ...latest.filter((p) => belongs(p, mint) && !isPumpfunCurveDex(p.dexId))];
    } else if (graduated.has(mint) && !(latest && hasCurvePair(mint, latest) && !hasNonCurvePool(mint, latest))) {
      // DB says graduated and /latest does not confirm a curve-only token (failed, or lists no curve pair).
      out = out.filter((p) => !belongs(p, mint));
    }
  }
  return out;
}
