/**
 * Non-memecoin majors: wrapped assets, stables, liquid-staking SOL, tokenized stocks, and protocol / L1 tokens.
 * Tracked wallets swap through them, so wallet discovery picks them up, but Keel only scores memecoins.
 * Matching tokens are stored as rejected_junk with archive_reason 'major' (rows are kept, never deleted).
 */

/** Known major mints (Solana). Editable; add a mint here to stop tracking it. */
export const MAJOR_MINTS: readonly string[] = [
  // Wrapped / bridged majors
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (Wormhole)
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // WETH (Wormhole)
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
  // Stables (USDC/USDT/USDS/PYUSD are quote mints in junk.ts)
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB", // USD1
  // Liquid-staking SOL
  "pSo1f9nQXWgXibFtKf7NWYxb5enAM4qfP6UJSiXRQfL", // PSOL (Phantom staked SOL)
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", // JupSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", // INF
  "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85", // BNSOL
  // Protocol / L1 / exchange tokens
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", // RAY
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
  "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", // JTO
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", // PYTH
  "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", // ORCA
  "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof", // RENDER
  "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux", // HNT
  "85VBFQZC9TZkfaptBWjvUw7YbZjy52A6mjtPGjstQAmQ", // W (Wormhole)
  "KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS", // KMNO
  "DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7", // DRIFT
  "TNSRxcUxoT9xBG3de7PiJyTDYu7kskLqcpddxnEJAS6", // TNSR
  "3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG", // NEAR
  "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", // PUMP (pump.fun protocol token)
  "HsRpHQn6VbyMs5b5j5SV6xQ2VvpvvCCzu19GjytVSCoz", // STRK
  "Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs", // GRASS
  "BPxxfRCXkUVhig4HS1Lh7kZqV6SPJhzfEk4x6fVBjPCy", // BP (Backpack)
  "CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp", // CARDS (Collector Crypt)
  "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3", // SKR (Seeker)
  "98sMhvDwXj1RQi5c5Mndm3vPe9cBqPrbLaufMXFNMh5g", // HYPE
  "7ga6rtE9qSb3wdEiDCpTu2kHqoGVfT52jD8ign1rYTvx", // xHYPE
  "SHDWyBxihqiCj6YekG2GUr7wqKLeLAMK1gHZck9pL6y", // SHDW
  "5eyib4qghYGHNh7VvxSFGYLFJSanjq9hug9fR52kksnm", // PSG fan token
  "CrAr4RRJMBVwRsZtT62pEhfA9H5utymC2mVx8e7FreP2", // MON (Monad)
  "WLDTE73PPdfFFjhpBz8Yuhvx5N45gvgEgyMXqwa3rFn", // WLD
  "ARBzQTYDCW2KnVEjs1Mc81LekB1ibVFZKbSVmorkoT9d", // ARB
  "EicWvteVi2fWepEzS3FYWsnuPoP6caZfjnKqNvydLjCH", // LIT (Lighter)
];

/**
 * Name rule for tokenized stocks / ETFs / wrapped bridged assets. Never applied to pump.fun-style mints
 * (".. pump" / ".. bonk" suffix): those are memecoins even when the name says "Wrapped" or "ETF".
 */
export const MAJOR_NAME_PATTERNS: readonly RegExp[] = [
  /xStock\b/i,
  /Backpack Securities/i,
  /PreStocks\b/i,
  /Common Stock/i,
  /\(Wormhole\)/i,
  /\(Portal\)/i,
  /Staked SOL\b/i,
];

/** Same rule as MAJOR_NAME_PATTERNS, as a Postgres regex (case-insensitive ~*). */
export const MAJOR_NAME_REGEX_SQL = "(xStock\\M|Backpack Securities|PreStocks\\M|Common Stock|\\(Wormhole\\)|\\(Portal\\)|Staked SOL\\M)";

const majors = new Set(MAJOR_MINTS);

function launchpadMint(mint: string): boolean {
  return /(pump|bonk|moon|BAGS)$/.test(mint);
}

export function isMajorMint(mint: string): boolean {
  return majors.has(mint);
}

export function isMajor(mint: string, name?: string | null, symbol?: string | null): boolean {
  if (majors.has(mint)) return true;
  if (launchpadMint(mint)) return false;
  const text = `${name ?? ""} ${symbol ?? ""}`;
  return MAJOR_NAME_PATTERNS.some((p) => p.test(text));
}

/** SQL predicate (tokens alias t) matching majors. */
export function majorSql(alias = "t"): string {
  const list = MAJOR_MINTS.map((m) => `'${m}'`).join(", ");
  return `(${alias}.mint IN (${list}) OR (${alias}.mint !~ '(pump|bonk|moon|BAGS)$' AND (coalesce(${alias}.name, '') || ' ' || coalesce(${alias}.symbol, '')) ~* '${MAJOR_NAME_REGEX_SQL}'))`;
}
