import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { refreshGains } from "@/lib/pipeline";

export const OMEGA_REFRESH_LIMIT = 300;
const MIN_AGE_MINUTES = 6;

/**
 * Tokens Omega ranks (successful buys by enabled wallets in the last 24h) whose market reading is
 * older than MIN_AGE_MINUTES, newest buyers first, then stalest. Omega treats price, liquidity and
 * confidence as expired after 20 minutes, so these are the tokens that would otherwise sit unscored.
 */
export async function omegaStaleMints(db: AppDb, limit = OMEGA_REFRESH_LIMIT): Promise<string[]> {
  const rows = asRows<{ mint: string }>(
    await db.execute(sql`
      select t.mint from tokens t
      join (
        select r.mint, max(r.block_time) last_buy
        from raw_events r join wallets w on w.address = r.wallet and w.enabled
        where not r.err and r.side = 'buy' and r.mint is not null
          and r.block_time > now() - interval '24 hours' and r.block_time <= now()
        group by r.mint
      ) f on f.mint = t.mint
      where t.status in ('watching', 'candidate')
        and (t.last_checked_at is null or t.last_checked_at < now() - make_interval(mins => ${MIN_AGE_MINUTES}))
      order by (f.last_buy > now() - interval '30 minutes') desc, t.last_checked_at asc nulls first, t.mint
      limit ${limit}`),
  );
  return rows.map((r) => r.mint);
}

/** Refresh Omega's inputs with the same batched DexScreener path (30 mints per call) the gains cron uses. No Helius. */
export async function refreshOmegaInputs(db: AppDb, deadline: number, limit = OMEGA_REFRESH_LIMIT) {
  const mints = await omegaStaleMints(db, limit);
  if (!mints.length) return { due: 0, updated: 0 };
  const out = await refreshGains(db, { mints, deadline, reserveMs: 6_000 });
  return { due: mints.length, updated: out.updated, error: out.error };
}
