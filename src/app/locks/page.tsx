import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { LocksLive } from "@/components/locks-table";
import { getDb } from "@/lib/db/index";
import { loadLockTable } from "@/lib/conf80/locks-table";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keel · Locked tokens" };

export default async function LocksPage() {
  const db = await getDb();
  const rows = await loadLockTable(db);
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
        </div>
        <AppNav current="locks" />
      </header>
      <section className="k-locks-summary">
        <p className="k-dim">
          Smart money = GMGN smart-degen holder count (the &quot;SM&quot; tag), taken at lock when captured, otherwise the current value (marked *). Performance buckets use captures from the lock only.
          {unknown ? ` ${unknown} lock${unknown === 1 ? " has" : "s have"} no smart-money data.` : ""}
        </p>
      </section>
      <LocksLive rows={rows} />
    </div>
  );
}

