import Link from "next/link";
import { sql } from "drizzle-orm";
import { AppNav } from "@/components/app-nav";
import { getDb } from "@/lib/db/index";
import { asDate, asRows } from "@/lib/db/rows";
import { fmtTime, shortAddress } from "@/lib/format";

export const dynamic = "force-dynamic";

const sections = [
  ["/locks", "Conf80 lock log", "Frozen entries, veto evidence and lock performance."],
  ["/wallets/review", "Wallet review", "Which tokens each tracked wallet brought in."],
  ["/coverage", "Capture coverage", "Missing fields, provider limits and retry queues."],
  ["/logs/wallet-leaderboard", "Wallet leaderboard", "GMGN activity and scanned wallets."],
  ["/intel/curve", "Curve watch", "Tokens observed before migration."],
] as const;

async function walletActivity() {
  const db = await getDb();
  return asRows<Record<string, unknown>>(await db.execute(sql`
    WITH tracked AS (
      (SELECT signature, wallet, mint, side, block_time
       FROM raw_events
       WHERE side IN ('buy', 'sell') AND NOT COALESCE(err, false)
       ORDER BY ingested_at DESC LIMIT 150)
      UNION ALL
      (SELECT signature, wallet, mint, side, block_time
       FROM wallet_follow_buys WHERE side IN ('buy', 'sell')
       ORDER BY block_time DESC LIMIT 150)
    ), unique_trades AS (
      SELECT DISTINCT ON (signature, wallet, mint, side) *
      FROM tracked ORDER BY signature, wallet, mint, side, block_time DESC NULLS LAST
    )
    SELECT e.signature, e.wallet, e.mint, e.side, e.block_time, w.label, t.symbol
    FROM unique_trades e
    JOIN wallets w ON w.address = e.wallet
    LEFT JOIN tokens t ON t.mint = e.mint
    ORDER BY e.block_time DESC NULLS LAST, e.signature DESC LIMIT 50
  `));
}

export default async function LogsPage() {
  const events = await walletActivity().catch((error: unknown) => {
    console.error("[keel] wallet activity", error);
    return null;
  });
  return (
    <div className="k-page k-token-workspace">
      <header className="k-head"><h1>Logs</h1><AppNav current="logs" /></header>
      <ul className="k-token-results">
        {sections.map(([href, label, detail]) => <li key={href}><Link href={href}>{label}</Link><p>{detail}</p></li>)}
      </ul>
      <h2>Recent wallet activity</h2>
      <p className="k-dim">Up to 50 recent successful buys and sells from the wallet feeds. Times shown are on-chain block times.</p>
      {events == null ? <p role="alert">Wallet activity is unavailable.</p> : events.length === 0 ? <p>No buys or sells recorded.</p> :
        <ul className="k-token-results">{events.map((e) => {
          const at = asDate(e.block_time);
          return <li key={`${e.signature}:${e.wallet}:${e.mint}:${e.side}`}>
            <strong>{e.side === "buy" ? "Buy" : "Sell"}</strong>{" · "}
            {typeof e.mint === "string" ? <Link href={`/tokens/${e.mint}`}>{String(e.symbol ?? shortAddress(e.mint))}</Link> : "Unknown token"}
            <p>{String(e.label ?? shortAddress(String(e.wallet)))} · {at ? fmtTime(at.toISOString()) : "Block time unavailable"}</p>
            <a href={`https://solscan.io/tx/${encodeURIComponent(String(e.signature))}`}>Transaction</a>
          </li>;
        })}</ul>}
    </div>
  );
}
