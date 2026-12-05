import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { LocksLive } from "@/components/locks-table";
import { getDb } from "@/lib/db/index";
import { loadLockTable } from "@/lib/conf80/locks-table";
import { loadExitFeed } from "@/lib/trade/exit-alerts";
import { EXIT_LABEL } from "@/lib/trade/plan";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Locked tokens" };

export default async function LocksPage() {
  const db = await getDb();
  const rows = await loadLockTable(db);
  const feed = await loadExitFeed(db, 30).catch(() => []);
  const tradeable = rows.filter((r) => r.trade.tag === "tradeable").length;
  const skipped = rows.filter((r) => r.trade.tag === "skip").length;
  const unknown = rows.filter((r) => r.smart == null).length;
  const relocks = rows.filter((r) => r.relock).length;
  const unverified = rows.filter((r) => r.holdersUnverified).length;
  const aPlusAtLock = rows.filter((r) => !r.relock && r.aPlusAtLock).length;
  const laterAPlus = rows.filter((r) => !r.relock && r.laterAPlus).length;
  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><Link href="/">Keel</Link></div>
          <h1>Locked tokens</h1>
          <p className="k-sub">Every Conf80 lock since the 11:07 AM IST fresh start ({rows.length}). Gains are measured from the lock. Tap a header to sort.</p>
          <p className="k-sub">{rows.length - relocks} first locks · {relocks} re-lock{relocks === 1 ? "" : "s"} (tagged, excluded from stats) · {unverified} holder-unverified · A+ at lock {aPlusAtLock} · later A+ {laterAPlus}</p>
          <p className="k-sub">Trade label (label only, nothing is blocked): {tradeable} Tradeable · {skipped} Skip</p>
        </div>
        <AppNav current="locks" />
      </header>
      <section className="k-locks-summary">
        <p className="k-dim">
          Smart money = GMGN smart-degen holder count (the &quot;SM&quot; tag), taken at lock when captured, otherwise the current value (marked *).
          {unknown ? ` ${unknown} lock${unknown === 1 ? " has" : "s have"} no smart-money data.` : ""}
        </p>
      </section>
      <section className="k-locks-summary">
        <h2>Exit alerts (Tradeable locks)</h2>
        {feed.length ? (
          <ul className="k-dim">
            {feed.map((a) => (
              <li key={`${a.mint}-${a.kind}-${a.at}`}>
                <a className="k-link" href={`/tokens/${a.mint}`}>{a.symbol ?? a.mint.slice(0, 6)}</a> · <b>{EXIT_LABEL[a.kind]}</b> · {a.x != null ? `${a.x.toFixed(2)}x of lock` : ""} · {new Date(a.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })} IST
                {a.mode === "catchup" ? " · already true when first seen (not pushed)" : a.push === "sent" ? " · pushed to ntfy" : a.push === "failed" ? " · push failed" : ""}
              </li>
            ))}
          </ul>
        ) : <p className="k-dim">No exit alerts yet. They fire once per lock: 1.5x take half, -40% stop, 30% off peak trail, 3h marker. Pushed to ntfy as they happen.</p>}
      </section>
      <LocksLive rows={rows} />
    </div>
  );
}
